"""Coverage-focused tests for the chatbot app.

These exercise branches that the behavioural suite does not need: provider
failures, the probe command's individual checks, and the background worker's
error handling. Nothing here calls Gemini or Pinecone.
"""

from io import StringIO
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import Mock, patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from rest_framework.exceptions import NotAcceptable
from rest_framework.renderers import JSONRenderer
from rest_framework.test import APITestCase, APIRequestFactory
from langchain_core.messages import AIMessage, HumanMessage

from apps.articles.models import Article

from . import indexing, ingestion, llm, rag_chat
from .llm import LLMServiceError
from .management.commands.check_llm import Command, _Probe
from .models import Conversation
from .rag_chat import (
    ChatServiceError,
    _history_messages,
    _messages_for,
    answer_question,
    chunk_text,
    get_llm,
    stream_answer,
)
from .views import EventStreamNegotiation


class FakeResponse:
    def __init__(self, content):
        self.content = content


class CheckLLMGenerationTests(TestCase):
    def command(self):
        return Command()

    @patch("apps.chatbot.management.commands.check_llm.build_llm")
    def test_generation_reports_the_reply(self, build_llm):
        build_llm.return_value.invoke.return_value = FakeResponse("ready")

        detail = self.command()._check_generation("m", 1)

        self.assertEqual(detail, "replied 'ready'")
        build_llm.assert_called_once_with(model="m", timeout=1, max_retries=0)

    @patch("apps.chatbot.management.commands.check_llm.build_llm")
    def test_system_instruction_is_honoured(self, build_llm):
        build_llm.return_value.invoke.return_value = FakeResponse("Pineapple")

        self.assertEqual(self.command()._check_system_instruction("m", 1), "honoured")

    @patch("apps.chatbot.management.commands.check_llm.build_llm")
    def test_system_instruction_can_be_ignored(self, build_llm):
        build_llm.return_value.invoke.return_value = FakeResponse("banana")

        with self.assertRaisesRegex(RuntimeError, "ignored the system instruction"):
            self.command()._check_system_instruction("m", 1)

    @patch("apps.chatbot.management.commands.check_llm.build_llm")
    def test_streaming_returns_the_first_text_chunk(self, build_llm):
        build_llm.return_value.stream.return_value = [
            FakeResponse(""),
            FakeResponse("one"),
        ]

        self.assertIn("one", self.command()._check_streaming("m", 1))

    @patch("apps.chatbot.management.commands.check_llm.build_llm")
    def test_streaming_without_text_is_a_failure(self, build_llm):
        build_llm.return_value.stream.return_value = [FakeResponse("")]

        with self.assertRaisesRegex(RuntimeError, "no text"):
            self.command()._check_streaming("m", 1)

    @patch("apps.chatbot.management.commands.check_llm.build_llm")
    def test_structured_output_accepts_a_probe(self, build_llm):
        build_llm.return_value.with_structured_output.return_value.invoke.return_value = _Probe(
            answer="ready"
        )

        self.assertEqual(
            self.command()._check_structured_output("m", 1), "answer='ready'"
        )

    @patch("apps.chatbot.management.commands.check_llm.build_llm")
    def test_structured_output_accepts_a_mapping(self, build_llm):
        build_llm.return_value.with_structured_output.return_value.invoke.return_value = {
            "answer": "ready"
        }

        self.assertIn("ready", self.command()._check_structured_output("m", 1))

    @patch("apps.chatbot.management.commands.check_llm.build_llm")
    def test_structured_output_rejects_a_blank_answer(self, build_llm):
        build_llm.return_value.with_structured_output.return_value.invoke.return_value = _Probe(
            answer="   "
        )

        with self.assertRaisesRegex(RuntimeError, "empty structured response"):
            self.command()._check_structured_output("m", 1)

    def test_text_normalises_every_content_shape(self):
        command = self.command()

        self.assertEqual(command._text(SimpleNamespace(content=" hi ")), "hi")
        self.assertEqual(
            command._text(SimpleNamespace(content=["a", {"text": "b"}, 3])), "ab"
        )
        with self.assertRaises(LLMServiceError):
            command._text(SimpleNamespace(content=123))

    @patch("apps.chatbot.management.commands.check_llm.time.sleep")
    def test_retry_recovers_from_a_transient_failure(self, sleep):
        calls = []

        def call():
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError("503 UNAVAILABLE")
            return "ok"

        self.assertEqual(self.command()._retry(call), "ok")
        sleep.assert_called_once()

    def test_retry_does_not_retry_a_missing_capability(self):
        def call():
            raise RuntimeError("404 NOT_FOUND")

        with self.assertRaises(RuntimeError):
            self.command()._retry(call)

    @patch("apps.chatbot.management.commands.check_llm.time.sleep")
    def test_retry_gives_up_after_three_attempts(self, sleep):
        def call():
            raise RuntimeError("503 UNAVAILABLE")

        with self.assertRaises(RuntimeError):
            self.command()._retry(call)
        self.assertEqual(sleep.call_count, 2)

    def test_handle_reports_success(self):
        with (
            patch.object(Command, "_check_generation", return_value="ok"),
            patch.object(Command, "_check_system_instruction", return_value="ok"),
            patch.object(Command, "_check_streaming", return_value="ok"),
            patch.object(Command, "_check_structured_output", return_value="ok"),
        ):
            out = StringIO()
            call_command("check_llm", "--model", "a-model", stdout=out)

        self.assertIn("usable for chat", out.getvalue())

    def test_handle_reports_a_failed_capability(self):
        with (
            patch.object(
                Command, "_check_generation", side_effect=RuntimeError("nope")
            ),
            patch.object(Command, "_check_system_instruction", return_value="ok"),
            patch.object(Command, "_check_streaming", return_value="ok"),
            patch.object(Command, "_check_structured_output", return_value="ok"),
        ):
            with self.assertRaises(CommandError):
                call_command("check_llm", "--model", "a-model", stdout=StringIO())


class RagChatCoverageTests(TestCase):
    def setUp(self):
        self.article = Article.objects.create(
            title="Article",
            slug="article",
            content={"blocks": []},
            is_published=True,
        )

    @override_settings(GEMINI_API_KEY="")
    def test_get_llm_translates_a_configuration_error(self):
        with self.assertRaises(ChatServiceError):
            get_llm()

    def test_chunk_text_handles_every_content_shape(self):
        self.assertEqual(chunk_text(SimpleNamespace(content="x")), "x")
        self.assertEqual(
            chunk_text(SimpleNamespace(content=["a", {"text": "b"}, {"n": 1}, 2])),
            "ab",
        )
        self.assertEqual(chunk_text(SimpleNamespace(content=123)), "")
        self.assertEqual(chunk_text("raw"), "raw")

    def test_history_skips_blank_rows_and_maps_roles(self):
        messages = _history_messages(
            [
                SimpleNamespace(role="assistant", content="answer"),
                SimpleNamespace(role="user", content="   "),
                SimpleNamespace(role="user", content="question"),
            ]
        )

        self.assertEqual(len(messages), 2)
        self.assertIsInstance(messages[0], AIMessage)
        self.assertIsInstance(messages[1], HumanMessage)

    def test_messages_for_re_raises_a_chat_error(self):
        with patch(
            "apps.chatbot.rag_chat.get_vectorstore",
            side_effect=ChatServiceError("down"),
        ):
            with self.assertRaises(ChatServiceError):
                _messages_for(self.article, "why?")

    def test_messages_for_wraps_a_retrieval_failure(self):
        with patch(
            "apps.chatbot.rag_chat.get_vectorstore", side_effect=RuntimeError("boom")
        ):
            with self.assertRaises(ChatServiceError):
                _messages_for(self.article, "why?")

    def test_messages_for_wraps_a_prompt_failure(self):
        vectorstore = Mock()
        vectorstore.similarity_search.return_value = []

        with (
            patch("apps.chatbot.rag_chat.get_vectorstore", return_value=vectorstore),
            patch("apps.chatbot.rag_chat.SYSTEM_PROMPT") as prompt,
        ):
            prompt.format.side_effect = RuntimeError("bad prompt")

            with self.assertRaises(ChatServiceError):
                _messages_for(self.article, "why?")

    def test_messages_for_re_raises_a_chat_error_from_the_prompt(self):
        vectorstore = Mock()
        vectorstore.similarity_search.return_value = []

        with (
            patch("apps.chatbot.rag_chat.get_vectorstore", return_value=vectorstore),
            patch("apps.chatbot.rag_chat.SYSTEM_PROMPT") as prompt,
        ):
            prompt.format.side_effect = ChatServiceError("bad prompt")

            with self.assertRaises(ChatServiceError):
                _messages_for(self.article, "why?")

    def test_answer_question_re_raises_a_chat_error(self):
        with (
            patch("apps.chatbot.rag_chat._messages_for", return_value=[]),
            patch(
                "apps.chatbot.rag_chat.get_llm",
                side_effect=ChatServiceError("down"),
            ),
        ):
            with self.assertRaises(ChatServiceError):
                answer_question(self.article, "why?")

    def test_answer_question_wraps_an_unexpected_failure(self):
        with (
            patch("apps.chatbot.rag_chat._messages_for", return_value=[]),
            patch("apps.chatbot.rag_chat.get_llm") as build,
        ):
            build.return_value.invoke.side_effect = RuntimeError("boom")

            with self.assertRaises(ChatServiceError):
                answer_question(self.article, "why?")

    def test_stream_answer_yields_pieces(self):
        with (
            patch("apps.chatbot.rag_chat._messages_for", return_value=[]),
            patch("apps.chatbot.rag_chat.get_llm") as build,
        ):
            build.return_value.stream.return_value = [
                FakeResponse("one "),
                FakeResponse("two"),
            ]

            self.assertEqual(list(stream_answer(self.article, "why?")), ["one ", "two"])

    def test_stream_answer_re_raises_a_chat_error(self):
        with (
            patch("apps.chatbot.rag_chat._messages_for", return_value=[]),
            patch("apps.chatbot.rag_chat.get_llm") as build,
        ):
            build.return_value.stream.side_effect = ChatServiceError("down")

            with self.assertRaises(ChatServiceError):
                list(stream_answer(self.article, "why?"))

    def test_stream_answer_wraps_an_unexpected_failure(self):
        with (
            patch("apps.chatbot.rag_chat._messages_for", return_value=[]),
            patch("apps.chatbot.rag_chat.get_llm") as build,
        ):
            build.return_value.stream.side_effect = RuntimeError("boom")

            with self.assertRaises(ChatServiceError):
                list(stream_answer(self.article, "why?"))


class IndexingCoverageTests(TestCase):
    def tearDown(self):
        indexing._started = False

    def test_ensure_worker_is_idempotent(self):
        indexing._started = False
        with patch("apps.chatbot.indexing.threading.Thread") as thread:
            indexing._ensure_worker()
            indexing._ensure_worker()

        thread.assert_called_once()

    def test_ensure_worker_returns_when_already_started(self):
        indexing._started = True
        with patch("apps.chatbot.indexing.threading.Thread") as thread:
            indexing._ensure_worker()

        thread.assert_not_called()

    def test_worker_records_failures_and_finishes_the_job(self):
        jobs = Mock()
        jobs.get.side_effect = [1, 2, KeyboardInterrupt]
        sync = Mock(side_effect=[RuntimeError("missing settings"), ValueError("boom")])

        with (
            patch.object(indexing, "_queue", jobs),
            patch.object(indexing, "_sync", sync),
            patch.object(indexing, "close_old_connections"),
        ):
            with self.assertRaises(KeyboardInterrupt):
                indexing._worker()

        self.assertEqual(sync.call_count, 2)
        self.assertEqual(jobs.task_done.call_count, 2)

    def test_sync_indexes_a_published_article(self):
        article = Article.objects.create(
            title="Published",
            slug="published",
            content={"blocks": []},
            is_published=True,
        )

        with patch("apps.chatbot.ingestion.ingest_article", return_value=2) as ingest:
            indexing._sync(article.pk)

        ingest.assert_called_once_with(article)

    def test_sync_removes_vectors_for_unpublished_or_missing_rows(self):
        draft = Article.objects.create(
            title="Draft", slug="draft", content={"blocks": []}, is_published=False
        )

        with patch("apps.chatbot.ingestion.remove_article_vectors") as remove:
            indexing._sync(draft.pk)
            indexing._sync(999999)

        self.assertEqual(remove.call_count, 2)

    def test_enqueue_swallows_an_unconvertible_id(self):
        class BadId:
            def __int__(self):
                raise ValueError("not an id")

        with patch.object(indexing, "_auto_index_enabled", return_value=True):
            indexing.enqueue_reindex(BadId())


@override_settings(
    PINECONE_API_KEY="key",
    PINECONE_INDEX_NAME="index",
    GEMINI_API_KEY="gemini",
)
class IngestionCoverageTests(TestCase):
    def test_missing_settings_raise(self):
        with patch("apps.chatbot.indexing.rag_configured", return_value=False):
            with self.assertRaises(RuntimeError):
                ingestion.get_embeddings()

    def test_strip_inline_html_rejects_non_text(self):
        self.assertEqual(ingestion._strip_inline_html(None), "")

    def test_media_blocks_contribute_their_labels_to_retrieval_text(self):
        content = {
            "blocks": [
                {
                    "type": "pdf",
                    "data": {
                        "file": {
                            "url": "https://example.com/notes.pdf",
                            "name": "notes.pdf",
                        },
                        "caption": "Important questions",
                    },
                }
            ]
        }

        self.assertIn("Important questions", ingestion.article_content_to_text(content))

    def test_content_to_text_reads_raw_blocks(self):
        content = {"blocks": [{"type": "raw", "data": {"html": "<b>hello</b>"}}]}

        self.assertEqual(ingestion.article_content_to_text(content), "hello")

    def test_ingest_article_deletes_then_batches(self):
        article = SimpleNamespace(
            id=7,
            slug="long-article",
            title="Long article",
            excerpt="Excerpt",
            content={
                "blocks": [
                    {"type": "paragraph", "data": {"text": "word " * 400}},
                ]
            },
        )
        index = Mock()
        index.delete.side_effect = Exception("Namespace not found")
        store = Mock()

        with (
            patch("apps.chatbot.ingestion._pinecone_index", return_value=index),
            patch("apps.chatbot.ingestion.get_vectorstore", return_value=store),
            patch("apps.chatbot.ingestion.EMBED_BATCH_SIZE", 1),
            patch("apps.chatbot.ingestion.EMBED_BATCH_DELAY", 0),
            patch("apps.chatbot.ingestion.time.sleep") as sleep,
        ):
            total = ingestion.ingest_article(article)

        self.assertGreater(total, 1)
        self.assertEqual(store.add_texts.call_count, total)
        sleep.assert_called()

    def test_ingest_article_reraises_an_unexpected_delete_failure(self):
        article = SimpleNamespace(
            id=7,
            slug="long-article",
            title="Long article",
            excerpt="",
            content={"blocks": []},
        )
        index = Mock()
        index.delete.side_effect = Exception("boom")

        with patch("apps.chatbot.ingestion._pinecone_index", return_value=index):
            with self.assertRaises(Exception):
                ingestion.ingest_article(article)


class LLMCoverageTests(TestCase):
    @override_settings(GEMINI_API_KEY="")
    def test_build_llm_requires_a_key(self):
        with self.assertRaises(LLMServiceError):
            llm.build_llm()

    def test_response_text_reads_dict_parts(self):
        self.assertEqual(
            llm.response_text(SimpleNamespace(content=["a", {"text": "b"}])), "ab"
        )


class ChatbotViewCoverageTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.user = get_user_model().objects.create_user(
            email="user@example.com", username="user"
        )
        self.article = Article.objects.create(
            title="Article",
            slug="article",
            content={"blocks": []},
            is_published=True,
        )

    def test_a_numeric_url_falls_back_to_the_primary_key(self):
        self.client.force_authenticate(self.user)

        with patch("apps.chatbot.views.answer_question", return_value="answer"):
            response = self.client.post(
                f"/api/articles/{self.article.pk}/ask/",
                {"question": "Why?"},
                format="json",
            )

        self.assertEqual(response.status_code, 200)

    def test_the_whole_reply_reports_an_unexpected_failure(self):
        self.client.force_authenticate(self.user)

        with patch(
            "apps.chatbot.views.answer_question", side_effect=ValueError("boom")
        ):
            response = self.client.post(
                "/api/articles/article/ask/", {"question": "Why?"}, format="json"
            )

        self.assertEqual(response.status_code, 502)

    def test_the_stream_reports_an_unexpected_failure_before_the_first_chunk(self):
        self.client.force_authenticate(self.user)

        with patch("apps.chatbot.views.stream_answer", side_effect=ValueError("boom")):
            response = self.client.post(
                "/api/articles/article/ask/stream/",
                {"question": "Why?"},
                format="json",
            )

        self.assertEqual(response.status_code, 502)

    def test_the_stream_reports_an_unexpected_failure_mid_reply(self):
        def pieces():
            yield "first"
            raise ValueError("boom")

        self.client.force_authenticate(self.user)

        with patch("apps.chatbot.views.stream_answer", return_value=pieces()):
            response = self.client.post(
                "/api/articles/article/ask/stream/",
                {"question": "Why?"},
                format="json",
            )

        body = b"".join(response.streaming_content).decode()
        self.assertIn("chat_error", body)

    def test_negotiation_falls_back_when_no_renderer_matches(self):
        request = APIRequestFactory().get("/", HTTP_ACCEPT="text/event-stream")
        renderers = [JSONRenderer()]

        with patch(
            "rest_framework.negotiation.DefaultContentNegotiation.select_renderer",
            side_effect=NotAcceptable,
        ):
            renderer, media_type = EventStreamNegotiation().select_renderer(
                request, renderers
            )

        self.assertIs(renderer, renderers[0])
        self.assertEqual(media_type, renderers[0].media_type)

    def test_conversation_string_representation(self):
        conversation = Conversation.objects.create(user=self.user, article=self.article)

        self.assertEqual(str(conversation), f"{self.user.email} — {self.article.title}")

    def test_a_locked_article_refuses_the_assistant(self):
        paid = Article.objects.create(
            title="Paid",
            slug="paid",
            content={"blocks": []},
            is_published=True,
            is_paid=True,
            price=Decimal("99.00"),
        )
        self.client.force_authenticate(self.user)

        ask = self.client.post(
            f"/api/articles/{paid.slug}/ask/", {"question": "Why?"}, format="json"
        )
        history = self.client.get(f"/api/articles/{paid.slug}/conversation/")

        self.assertEqual(ask.status_code, 402)
        self.assertEqual(history.status_code, 402)


class IngestArticlesCommandTests(TestCase):
    def test_purge_and_slug_cannot_be_combined(self):
        with self.assertRaises(CommandError):
            call_command("ingest_articles", slug="a", purge=True, stdout=StringIO())

    def test_a_missing_slug_is_an_error(self):
        with self.assertRaises(CommandError):
            call_command("ingest_articles", slug="missing", stdout=StringIO())

    @patch(
        "apps.chatbot.management.commands.ingest_articles.purge_namespace",
        side_effect=RuntimeError("provider down"),
    )
    def test_a_purge_failure_is_reported(self, purge):
        with self.assertRaises(CommandError):
            call_command("ingest_articles", purge=True, stdout=StringIO())

    def test_no_published_articles_is_a_warning(self):
        out = StringIO()

        call_command("ingest_articles", stdout=out)

        self.assertIn("No published articles", out.getvalue())

    @patch("apps.chatbot.management.commands.ingest_articles.EMBED_BATCH_DELAY", 0)
    @patch("apps.chatbot.management.commands.ingest_articles.ingest_article")
    def test_a_failed_article_is_collected_and_reported(self, ingest):
        Article.objects.create(
            title="One", slug="one", content={"blocks": []}, is_published=True
        )
        Article.objects.create(
            title="Two", slug="two", content={"blocks": []}, is_published=True
        )
        ingest.side_effect = [RuntimeError("boom"), 2]

        with patch(
            "apps.chatbot.management.commands.ingest_articles.time.sleep"
        ) as sleep:
            with self.assertRaises(CommandError):
                call_command("ingest_articles", stdout=StringIO())

        sleep.assert_called_once()

    @patch("apps.chatbot.management.commands.ingest_articles.EMBED_BATCH_DELAY", 0)
    @patch(
        "apps.chatbot.management.commands.ingest_articles.ingest_article",
        return_value=1,
    )
    def test_a_clean_run_reports_success(self, ingest):
        Article.objects.create(
            title="One", slug="one", content={"blocks": []}, is_published=True
        )
        out = StringIO()

        with patch("apps.chatbot.management.commands.ingest_articles.time.sleep"):
            call_command("ingest_articles", stdout=out)

        self.assertIn("Ingestion complete", out.getvalue())
