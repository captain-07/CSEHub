"""Coverage-focused tests for the articles app.

The behavioural suites already pin what the API does; these tests exist to reach
the remaining branches — admin scoping, the PDF block mapper, media failure
paths, the seed commands and the quiz generator's rejected drafts.
"""

import io
import sys
from types import SimpleNamespace
from unittest.mock import patch

from django.contrib import admin as django_admin
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import RequestFactory, SimpleTestCase, TestCase
from django.utils import timezone
from PIL import Image
from pydantic import ValidationError as PydanticValidationError
from rest_framework.test import APITestCase

from .admin import ArticleAdmin, QuizQuestionAdmin
from .image_processing import (
    OptimisedImage,
    _optimise_animated,
    get_optimisation_settings,
)
from .management.commands.rewrite_image_urls import Command as RewriteCommand
from .management.commands.seed import Command as SeedCommand
from .media import _extension_from_name
from .models import (
    Article,
    ArticleReaction,
    Category,
    CodeSnippet,
    QuizQuestion,
    Tag,
)
from .pdf import (
    _block_flowables,
    _blocks,
    _inline,
    _list_items,
    _meta_line,
    _opener,
    _snippet_flowables,
    _styles,
)
from .permissions import IsArticleAuthorOrSuperuser, IsAuthorOrReadOnly
from .quiz_ai import (
    MAX_ARTICLE_CHARS,
    _difficulty_value,
    _normalise_questions,
    _sample_article,
    draft_questions,
    generate_quiz_questions,
)
from .serializers import (
    ArticleWriteSerializer,
    _content_words,
    unique_article_slug,
)


class ModelStringTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.user = User.objects.create_user(
            email="reader@example.com", username="reader"
        )
        self.category = Category.objects.create(name="DSA", slug="dsa")
        self.article = Article.objects.create(
            title="Titled", slug="titled", content={"blocks": []}
        )

    def test_every_model_has_a_useful_string_representation(self):
        tag = Tag.objects.create(name="Array", slug="array", category=self.category)
        question = QuizQuestion.objects.create(
            article=self.article,
            prompt="A prompt",
            option_a="A",
            option_b="B",
            option_c="C",
            option_d="D",
            correct_option=0,
        )
        ArticleReaction.objects.set_reaction(self.article, self.user, "like")
        reaction = ArticleReaction.objects.get(article=self.article)

        self.assertEqual(str(self.category), "DSA")
        self.assertEqual(str(tag), "Array")
        self.assertEqual(str(self.article), "Titled")
        self.assertEqual(str(question), f"{self.article.pk}: A prompt")
        self.assertEqual(str(reaction), f"{self.user.pk}:{self.article.pk}=like")

    def test_an_unknown_reaction_value_is_refused(self):
        with self.assertRaises(ValueError):
            ArticleReaction.objects.set_reaction(self.article, self.user, "love")


class PermissionTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.staff = User.objects.create_user(
            email="staff@example.com", username="staff", is_staff=True
        )
        self.reader = User.objects.create_user(
            email="reader@example.com", username="reader"
        )
        self.superuser = User.objects.create_superuser(
            email="root@example.com", username="root"
        )
        self.article = Article.objects.create(
            title="Owned", slug="owned", content={"blocks": []}, author=self.staff
        )

    def request(self, user, method="GET"):
        return SimpleNamespace(user=user, method=method)

    def test_review_permission_refuses_anonymous_and_non_staff(self):
        permission = IsArticleAuthorOrSuperuser()

        self.assertFalse(
            permission.has_object_permission(
                self.request(SimpleNamespace(is_authenticated=False)),
                None,
                self.article,
            )
        )
        self.assertFalse(
            permission.has_object_permission(
                self.request(self.reader), None, self.article
            )
        )

    def test_review_permission_lets_a_superuser_through(self):
        permission = IsArticleAuthorOrSuperuser()

        self.assertTrue(
            permission.has_object_permission(
                self.request(self.superuser), None, self.article
            )
        )

    def test_reads_are_always_allowed_but_strangers_cannot_write(self):
        permission = IsAuthorOrReadOnly()

        self.assertTrue(
            permission.has_object_permission(
                self.request(self.reader, "GET"), None, self.article
            )
        )
        self.assertTrue(
            permission.has_object_permission(
                self.request(self.reader, "HEAD"), None, self.article
            )
        )
        self.assertFalse(
            permission.has_object_permission(
                self.request(self.reader, "PATCH"), None, self.article
            )
        )


class AdminCoverageTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.superuser = User.objects.create_superuser(
            email="root@example.com", username="root"
        )
        self.staff = User.objects.create_user(
            email="staff@example.com", username="staff", is_staff=True
        )
        self.other = User.objects.create_user(
            email="other@example.com", username="other", is_staff=True
        )
        self.owned = Article.objects.create(
            title="Owned", slug="owned", content={"blocks": []}, author=self.staff
        )
        self.stranger = Article.objects.create(
            title="Stranger", slug="stranger", content={"blocks": []}, author=self.other
        )
        self.unowned = Article.objects.create(
            title="Unowned", slug="unowned", content={"blocks": []}
        )
        self.model_admin = ArticleAdmin(Article, django_admin.site)

    def request(self, user):
        request = RequestFactory().get("/admin/articles/article/")
        request.user = user
        return request

    def test_a_superuser_sees_every_article(self):
        queryset = self.model_admin.get_queryset(self.request(self.superuser))

        self.assertEqual(queryset.count(), 3)

    def test_a_staff_editor_sees_only_their_own_and_unowned_articles(self):
        queryset = self.model_admin.get_queryset(self.request(self.staff))

        self.assertEqual(
            set(queryset.values_list("slug", flat=True)), {"owned", "unowned"}
        )

    def test_change_permission_follows_the_queryset_scope(self):
        self.assertFalse(
            self.model_admin.has_change_permission(self.request(self.staff), None)
        )
        self.assertTrue(
            self.model_admin.has_change_permission(
                self.request(self.superuser), self.stranger
            )
        )
        self.assertTrue(
            self.model_admin.has_change_permission(self.request(self.staff), self.owned)
        )
        self.assertTrue(
            self.model_admin.has_change_permission(
                self.request(self.staff), self.unowned
            )
        )
        self.assertFalse(
            self.model_admin.has_change_permission(
                self.request(self.staff), self.stranger
            )
        )

    def test_delete_permission_matches_change_permission(self):
        self.assertTrue(
            self.model_admin.has_delete_permission(self.request(self.staff), self.owned)
        )
        self.assertFalse(
            self.model_admin.has_delete_permission(
                self.request(self.staff), self.stranger
            )
        )

    def test_quiz_admin_actions_toggle_every_selected_row(self):
        question = QuizQuestion.objects.create(
            article=self.owned,
            prompt="Question?",
            option_a="A",
            option_b="B",
            option_c="C",
            option_d="D",
            correct_option=0,
            is_active=False,
        )
        model_admin = QuizQuestionAdmin(QuizQuestion, django_admin.site)
        queryset = QuizQuestion.objects.filter(pk=question.pk)
        request = self.request(self.superuser)

        with patch.object(model_admin, "message_user"):
            model_admin.activate_selected(request, queryset)
        question.refresh_from_db()
        self.assertTrue(question.is_active)

        with patch.object(model_admin, "message_user"):
            model_admin.deactivate_selected(request, queryset)
        question.refresh_from_db()
        self.assertFalse(question.is_active)


class ImageProcessingCoverageTests(SimpleTestCase):
    def gif_bytes(self):
        buffer = io.BytesIO()
        frames = [Image.new("RGB", (20, 20), (i * 40, 100, 200)) for i in range(2)]
        frames[0].save(
            buffer,
            format="GIF",
            save_all=True,
            append_images=frames[1:],
            duration=50,
            loop=0,
        )
        return buffer.getvalue()

    def test_a_zero_length_original_is_never_divided_by(self):
        image = OptimisedImage(
            data=b"x",
            content_type="image/png",
            extension=".png",
            width=1,
            height=1,
            frames=1,
            original_bytes=0,
            changed=False,
        )

        self.assertEqual(image.saved_ratio, 0.0)

    def test_an_animated_image_with_no_frames_falls_back_to_the_original(self):
        raw = self.gif_bytes()

        with patch("PIL.ImageSequence.Iterator", return_value=iter([])):
            result = _optimise_animated(raw, get_optimisation_settings(), 2)

        self.assertEqual(result.data, raw)
        self.assertFalse(result.changed)

    def test_a_larger_reencode_keeps_the_gif_byte_for_byte(self):
        raw = self.gif_bytes()

        def oversized_save(self, fp, *args, **kwargs):
            fp.write(b"x" * (len(raw) + 1))

        with patch.object(Image.Image, "save", oversized_save):
            result = _optimise_animated(raw, get_optimisation_settings(), 2)

        self.assertEqual(result.data, raw)
        self.assertEqual(result.extension, ".gif")
        self.assertFalse(result.changed)


class MediaCoverageTests(APITestCase):
    def setUp(self):
        self.staff = get_user_model().objects.create_user(
            email="staff@example.com",
            username="staff",
            password="password",
            is_staff=True,
        )
        self.client.force_authenticate(self.staff)

    def upload(self):
        return self.client.post(
            "/api/uploads/images/",
            {
                "file": SimpleUploadedFile(
                    "photo.png", b"raw-bytes", content_type="image/png"
                )
            },
            format="multipart",
        )

    @patch("apps.articles.media.optimise_image", side_effect=ImportError("no pillow"))
    def test_a_missing_optimiser_is_a_503(self, optimise):
        response = self.upload()

        self.assertEqual(response.status_code, 503)

    @patch(
        "apps.articles.media.optimise_image",
        return_value=OptimisedImage(
            data=b"x",
            content_type="image/png",
            extension=".png",
            width=1,
            height=1,
            frames=1,
            original_bytes=1,
            changed=False,
        ),
    )
    @patch("apps.articles.media.MAX_UPLOAD_BYTES", 3)
    def test_an_unoptimised_upload_over_the_limit_is_refused(self, optimise):
        response = self.upload()

        self.assertEqual(response.status_code, 413)

    @patch(
        "apps.articles.media.optimise_image",
        return_value=OptimisedImage(
            data=b"x",
            content_type="image/png",
            extension=".png",
            width=1,
            height=1,
            frames=1,
            original_bytes=1,
            changed=True,
        ),
    )
    @patch(
        "apps.articles.media.default_storage.save",
        side_effect=ValidationError("rejected"),
    )
    def test_a_storage_rejection_becomes_a_400(self, save, optimise):
        response = self.upload()

        self.assertEqual(response.status_code, 400)

    def test_the_filename_fallback_only_uses_safe_extensions(self):
        self.assertEqual(_extension_from_name("photo.PNG", ""), ".png")
        self.assertEqual(
            _extension_from_name("photo.png", "application/octet-stream"), ".png"
        )
        self.assertEqual(_extension_from_name("photo.unknown", ""), "")
        self.assertEqual(_extension_from_name("", ""), "")
        self.assertEqual(_extension_from_name("photo.png", "application/pdf"), "")


class SerializerCoverageTests(APITestCase):
    def setUp(self):
        self.staff = get_user_model().objects.create_user(
            email="staff@example.com",
            username="staff",
            password="password",
            is_staff=True,
        )
        self.article = Article.objects.create(
            title="Existing",
            slug="existing",
            content={"blocks": []},
            author=self.staff,
        )
        self.client.force_authenticate(self.staff)

    def test_content_words_tolerates_junk_and_reads_urls(self):
        content = {
            "blocks": [
                "not a block",
                {"data": "not a mapping"},
                {"data": {"url": "https://example.com/a"}},
                {"data": {"items": ["one two", {"content": "three"}]}},
            ]
        }

        self.assertEqual(_content_words(content), 4)

    def test_an_empty_candidate_has_no_slug(self):
        self.assertEqual(unique_article_slug(""), "")

    def test_a_blank_title_and_slug_are_refused(self):
        serializer = ArticleWriteSerializer(data={})

        with self.assertRaises(Exception) as raised:
            serializer.validate({"title": "", "slug": ""})

        self.assertIn("slug", str(raised.exception))

    def test_duplicate_snippet_orders_are_refused(self):
        serializer = ArticleWriteSerializer()

        with self.assertRaises(Exception):
            serializer.validate_code_snippets([{"order": 1}, {"order": 1}])

    def test_more_than_five_hundred_blocks_is_refused(self):
        serializer = ArticleWriteSerializer()
        blocks = [{"type": "paragraph", "data": {"text": "x"}} for _ in range(501)]

        with self.assertRaises(Exception):
            serializer.validate_content({"blocks": blocks})

    def test_patching_relationships_replaces_tags_and_snippets(self):
        other = Article.objects.create(
            title="Other", slug="other", content={"blocks": []}, author=self.staff
        )
        self.assertTrue(other)
        tag = Tag.objects.create(
            name="Array",
            slug="array",
            category=Category.objects.create(name="DSA", slug="dsa"),
        )

        response = self.client.patch(
            f"/api/articles/{self.article.slug}/",
            {
                "tags": [tag.pk],
                "code_snippets": [
                    {"language": "python", "code": "print(1)", "order": 1}
                ],
            },
            format="json",
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(list(self.article.tags.all()), [tag])
        self.assertEqual(self.article.code_snippets.count(), 1)


class PdfCoverageTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.author = User.objects.create_user(
            email="author@example.com", username="author", display_name="Ann"
        )
        self.category = Category.objects.create(name="DSA", slug="dsa")
        self.styles = _styles()

    def test_unrecognised_tags_and_link_without_href_are_dropped(self):
        self.assertIsNone(_opener("<>"))
        self.assertIsNone(_opener("<span>"))
        self.assertIsNone(_opener("<a>"))

    def test_inline_parser_handles_stray_markup_and_safe_breaks(self):
        self.assertEqual(_inline("<>"), "&lt;&gt;")
        self.assertEqual(_inline("a<br>b"), "a<br/>b")
        self.assertEqual(_inline("a</br>b"), "ab")
        self.assertEqual(_inline("</span>x"), "x")

    def test_blocks_normalises_lists_and_rejects_other_shapes(self):
        self.assertEqual(
            len(_blocks([{"type": "paragraph", "data": {"text": "x"}}])), 1
        )
        self.assertEqual(_blocks(42), [])

    def test_legacy_blocks_skip_empty_chunks(self):
        blocks = _blocks("   \n\n# Heading\n\nBody")

        self.assertEqual(blocks[0]["type"], "header")
        self.assertEqual(blocks[0]["data"]["text"], "Heading")

    def test_a_non_list_items_payload_renders_nothing(self):
        self.assertIsNone(_list_items({"items": "one"}, self.styles))
        self.assertIsNone(_list_items({"items": [" ", ""]}, self.styles))

    def test_malformed_blocks_degrade_instead_of_raising(self):
        self.assertEqual(
            _block_flowables(
                {"type": "header", "data": {"level": "x", "text": "H"}},
                self.styles,
            )[0].text,
            "H",
        )
        self.assertEqual(
            _block_flowables({"type": "quote", "data": {"text": ""}}, self.styles),
            [],
        )
        self.assertEqual(
            _block_flowables({"type": "image", "data": {}}, self.styles), []
        )
        self.assertEqual(
            _block_flowables({"type": "linkTool", "data": {"url": ""}}, self.styles),
            [],
        )
        self.assertEqual(
            _block_flowables(
                {
                    "type": "linkTool",
                    "data": {"url": "ftp://example.com", "text": "Local"},
                },
                self.styles,
            )[0].text,
            "Local",
        )
        self.assertEqual(
            _block_flowables(
                {"type": "raw", "data": {"text": "Raw text"}}, self.styles
            )[0].text,
            "Raw text",
        )
        self.assertEqual(
            _block_flowables({"type": "raw", "data": {"text": ""}}, self.styles), []
        )

    def test_the_meta_line_includes_the_category(self):
        article = Article.objects.create(
            title="Meta",
            slug="meta",
            content={"blocks": []},
            author=self.author,
            category=self.category,
        )

        self.assertIn("DSA", _meta_line(article))

    def test_a_blank_code_snippet_is_skipped(self):
        article = Article.objects.create(
            title="Snippets", slug="snippets", content={"blocks": []}
        )
        CodeSnippet.objects.create(article=article, language="python", code="   ")

        self.assertEqual(_snippet_flowables(article, self.styles), [])


class ViewsCoverageTests(APITestCase):
    def setUp(self):
        User = get_user_model()
        self.superuser = User.objects.create_superuser(
            email="root@example.com", username="root", password="password"
        )
        self.staff = User.objects.create_user(
            email="staff@example.com",
            username="staff",
            password="password",
            is_staff=True,
        )
        self.article = Article.objects.create(
            title="Published",
            slug="published",
            content={"blocks": []},
            is_published=True,
            author=self.staff,
        )
        self.paid = Article.objects.create(
            title="Paid",
            slug="paid",
            content={"blocks": []},
            is_published=True,
            author=self.staff,
            is_paid=True,
            price=10,
        )

    def test_a_superuser_may_assign_an_author_at_creation(self):
        self.client.force_authenticate(self.superuser)

        response = self.client.post(
            "/api/articles/",
            {
                "title": "Assigned",
                "slug": "assigned",
                "content": {"blocks": []},
                "author": self.staff.pk,
            },
            format="json",
        )

        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(Article.objects.get(slug="assigned").author, self.staff)

    def test_a_deployment_without_reportlab_answers_503(self):
        self.client.force_authenticate(self.staff)

        with patch.dict(sys.modules, {"apps.articles.pdf": None}):
            response = self.client.get(f"/api/articles/{self.paid.slug}/pdf/")

        self.assertEqual(response.status_code, 503)

    def test_an_unexpected_quiz_failure_is_a_502(self):
        self.client.force_authenticate(self.staff)

        with patch(
            "apps.articles.views.generate_quiz_questions",
            side_effect=RuntimeError("boom"),
        ):
            response = self.client.post(
                f"/api/articles/{self.article.slug}/quiz/generate/"
            )

        self.assertEqual(response.status_code, 502)

    def test_reindex_reports_success_and_both_failure_kinds(self):
        self.client.force_authenticate(self.staff)
        url = f"/api/articles/{self.article.slug}/reindex/"

        with patch("apps.articles.views.ingest_article", return_value=4):
            response = self.client.post(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["chunks"], 4)

        with patch(
            "apps.articles.views.ingest_article",
            side_effect=RuntimeError("not configured"),
        ):
            response = self.client.post(url)
        self.assertEqual(response.status_code, 503)

        with patch("apps.articles.views.ingest_article", side_effect=ValueError("bad")):
            response = self.client.post(url)
        self.assertEqual(response.status_code, 502)


class QuizAiCoverageTests(TestCase):
    def setUp(self):
        self.article = Article.objects.create(
            title="Hash Maps",
            slug="hash-maps",
            content={
                "blocks": [
                    {
                        "type": "paragraph",
                        "data": {"text": "A hash map gives average O(1) lookup."},
                    }
                ]
            },
            is_published=True,
        )

    def test_a_long_article_is_sampled_from_beginning_middle_and_end(self):
        sampled = _sample_article("a" * MAX_ARTICLE_CHARS + "z" * 100)

        self.assertIn("[... middle of article ...]", sampled)
        self.assertIn("[... end of article ...]", sampled)
        self.assertLess(len(sampled), MAX_ARTICLE_CHARS + 100)

    def test_an_easy_label_maps_to_beginner(self):
        self.assertEqual(_difficulty_value("easy"), QuizQuestion.DIFFICULTY_BEGINNER)

    def test_a_dict_result_is_validated_and_an_invalid_one_is_a_502(self):
        self.assertEqual(_normalise_questions({"questions": []}), [])

        with self.assertRaises(Exception) as raised:
            _normalise_questions({"questions": "nope"})
        self.assertEqual(raised.exception.status_code, 502)

    def test_an_article_without_text_is_refused_before_the_model(self):
        empty = Article.objects.create(
            title="Empty", slug="empty", content={"blocks": []}
        )

        with self.assertRaises(Exception) as raised:
            draft_questions(empty)
        self.assertEqual(raised.exception.status_code, 400)

    def test_invalid_structured_output_is_a_502(self):
        from .quiz_ai import DraftQuiz

        with self.assertRaises(PydanticValidationError) as raised:
            DraftQuiz.model_validate({"questions": "nope"})
        invalid = raised.exception

        with patch("apps.articles.quiz_ai.build_llm") as build_llm:
            build_llm.return_value.with_structured_output.return_value.invoke.side_effect = invalid
            with self.assertRaises(Exception) as raised:
                draft_questions(self.article)

        self.assertEqual(raised.exception.status_code, 502)

    def test_bad_options_and_a_blank_explanation_are_rejected(self):
        base = dict(
            prompt="What is the average lookup time?",
            correct_index=0,
            evidence="A hash map gives average O(1) lookup.",
            explanation="Because it is constant on average.",
            difficulty="beginner",
        )

        with patch(
            "apps.articles.quiz_ai.draft_questions",
            return_value=[
                SimpleNamespace(
                    **{
                        **base,
                        "prompt": "Duplicate options?",
                        "options": ["A", "A", "B", "C"],
                    }
                ),
                SimpleNamespace(
                    **{
                        **base,
                        "prompt": "Blank explanation?",
                        "options": ["A", "B", "C", "D"],
                        "explanation": "",
                    }
                ),
                SimpleNamespace(
                    **{
                        **base,
                        "prompt": "Which data structure?",
                        "options": ["A", "B", "C", "D"],
                    }
                ),
            ],
        ):
            created, rejected = generate_quiz_questions(self.article)

        self.assertEqual(len(created), 1)
        self.assertEqual(rejected, 2)

    def test_a_question_that_fails_model_validation_is_rejected(self):
        base = dict(
            prompt="What is the average lookup time?",
            options=["A", "B", "C", "D"],
            correct_index=0,
            evidence="A hash map gives average O(1) lookup.",
            explanation="Because it is constant on average.",
            difficulty="beginner",
        )

        with (
            patch(
                "apps.articles.quiz_ai.draft_questions",
                return_value=[SimpleNamespace(**base)],
            ),
            patch(
                "apps.articles.quiz_ai.QuizQuestion.full_clean",
                side_effect=ValidationError("bad"),
            ),
        ):
            with self.assertRaises(Exception) as raised:
                generate_quiz_questions(self.article)

        self.assertEqual(raised.exception.status_code, 502)

    def test_a_model_that_returns_nothing_is_a_502(self):
        with patch("apps.articles.quiz_ai.draft_questions", return_value=[]):
            with self.assertRaises(Exception) as raised:
                generate_quiz_questions(self.article)

        self.assertEqual(raised.exception.status_code, 502)


class GenerateQuizCommandCoverageTests(TestCase):
    def test_a_generation_error_becomes_a_command_error(self):
        empty = Article.objects.create(
            title="Empty", slug="empty", content={"blocks": []}
        )

        with self.assertRaises(CommandError):
            call_command("generate_quiz", empty.slug)


class SeedCommandCoverageTests(TestCase):
    def test_reseeding_backfills_a_null_author_on_a_plain_seeded_article(self):
        Article.objects.create(
            title="Boundaries",
            slug="binary-search-boundaries",
            content={"blocks": []},
            is_published=True,
        )

        call_command("seed", stdout=io.StringIO(), stderr=io.StringIO())

        self.assertIsNotNone(
            Article.objects.get(slug="binary-search-boundaries").author
        )

    def test_seed_quizzes_skips_articles_that_do_not_exist(self):
        SeedCommand().seed_quizzes()

        self.assertEqual(QuizQuestion.objects.count(), 0)


class SeedEngagementCoverageTests(TestCase):
    def setUp(self):
        self.article = Article.objects.create(
            title="Article", slug="article", content={"blocks": []}, is_published=True
        )

    def command(self, **options):
        values = dict(
            minimum=0,
            maximum=0,
            views_min=0,
            views_max=0,
            seed=1,
            verbosity=0,
        )
        values.update(options)
        return call_command("seed_engagement", **values)

    def test_negative_and_oversized_ranges_are_refused(self):
        for options in (
            {"minimum": -1},
            {"maximum": 101},
            {"views_min": -1},
            {"views_max": 10001},
            {"articles": -1},
        ):
            with self.subTest(options=options):
                with self.assertRaises(CommandError):
                    self.command(**options)

    def test_no_published_articles_is_an_error(self):
        Article.objects.all().delete()

        with self.assertRaises(CommandError):
            self.command()

    def test_a_dry_run_reports_the_reset_it_would_perform(self):
        demo = get_user_model().objects.create_user(
            email="demo.reader.01@example.invalid", username="demo_reader_01"
        )
        ArticleReaction.objects.set_reaction(self.article, demo, "like")

        out = io.StringIO()
        call_command(
            "seed_engagement",
            minimum=1,
            maximum=1,
            views_min=1,
            views_max=1,
            seed=1,
            reset_reactions=True,
            dry_run=True,
            verbosity=0,
            stdout=out,
        )

        self.assertIn("would remove existing demo reactions", out.getvalue())
        self.assertEqual(ArticleReaction.objects.count(), 1)

    def test_an_existing_username_with_a_different_email_is_refused(self):
        get_user_model().objects.create_user(
            email="real@example.com", username="demo_reader_01"
        )

        with self.assertRaises(CommandError):
            self.command(maximum=1, minimum=0)


class RewriteImageUrlsCoverageTests(TestCase):
    def test_an_empty_source_is_refused(self):
        with self.assertRaises(CommandError):
            RewriteCommand().handle(
                old="",
                apply=False,
                new="",
                strip_extension=False,
                dry_run_skip_featured=False,
            )

    def test_non_list_blocks_and_non_mapping_data_are_left_alone(self):
        Article.objects.create(title="Odd", slug="odd", content={"blocks": "nope"})
        Article.objects.create(
            title="Odd data",
            slug="odd-data",
            content={"blocks": [{"type": "image", "data": "nope"}]},
        )
        Article.objects.create(
            title="Top-level URL",
            slug="top-level-url",
            content={
                "blocks": [
                    {
                        "type": "image",
                        "data": {"url": "https://old.example.com/a.png"},
                    }
                ]
            },
        )

        call_command(
            "rewrite_image_urls",
            "--from",
            "old.example.com",
            "--to",
            "new.example.com",
            "--apply",
            stdout=io.StringIO(),
        )

        article = Article.objects.get(slug="odd")
        self.assertEqual(article.content, {"blocks": "nope"})
        self.assertEqual(
            Article.objects.get(slug="top-level-url").content["blocks"][0]["data"][
                "url"
            ],
            "https://new.example.com/a.png",
        )


class StorageCoverageTests(SimpleTestCase):
    def setUp(self):
        import cloudinary

        self.cloudinary = cloudinary
        current = cloudinary.config()
        self._original = {
            key: getattr(current, key)
            for key in ("cloud_name", "api_key", "api_secret", "secure")
        }
        cloudinary.config(
            cloud_name="demo", api_key="key", api_secret="secret", secure=True
        )

    def tearDown(self):
        self.cloudinary.config(**self._original)

    def test_a_successful_upload_returns_the_public_id(self):
        from .storage import CloudinaryArticleStorage

        storage = CloudinaryArticleStorage()

        with patch(
            "cloudinary.uploader.upload",
            return_value={"public_id": "articles/x"},
        ):
            saved = storage._save("articles/x.webp", ContentFile(b"data"))

        self.assertEqual(saved, "articles/x")
