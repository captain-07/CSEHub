"""Coverage-focused tests for the users app.

The authentication tests drive `SupabaseJWTAuthentication` through every branch
of account creation/linking with the token decoder patched, so no JWKS endpoint
is contacted.
"""

from datetime import timedelta
from unittest.mock import Mock, patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import IntegrityError
from django.test import RequestFactory, TestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.test import APITestCase

from .authentication import (
    SupabaseJWTAuthentication,
    SupabaseJWTAuthenticationScheme,
    _get_jwks_client,
)
from .models import UserSession
from .serializers import UserSessionSerializer
from .views import _client_ip, _record_session

SUPABASE = "https://project.supabase.co"


class AuthenticationCoverageTests(TestCase):
    def setUp(self):
        self.factory = RequestFactory()
        self.uid = str(uuid4())

    def request(self, token="valid-token", scheme="Bearer"):
        return self.factory.get("/api/me/", HTTP_AUTHORIZATION=f"{scheme} {token}")

    def test_the_openapi_scheme_is_a_bearer_token(self):
        scheme = SupabaseJWTAuthenticationScheme(target=SupabaseJWTAuthentication)
        definition = scheme.get_security_definition(None)

        self.assertEqual(definition["type"], "http")
        self.assertEqual(definition["scheme"], "bearer")

    def test_a_non_bearer_scheme_is_refused(self):
        with self.assertRaises(AuthenticationFailed):
            SupabaseJWTAuthentication().authenticate(self.request(scheme="Basic"))

    @override_settings(SUPABASE_URL="")
    def test_missing_supabase_url_is_refused(self):
        with self.assertRaises(AuthenticationFailed):
            SupabaseJWTAuthentication().authenticate(self.request())

    @override_settings(SUPABASE_URL=SUPABASE)
    @patch("apps.users.authentication.jwt.decode")
    @patch("apps.users.authentication._get_jwks_client")
    def test_a_token_without_a_subject_is_refused(self, get_client, decode):
        get_client.return_value.get_signing_key_from_jwt.return_value = Mock(key="key")
        decode.return_value = {"email": "user@example.com"}

        with self.assertRaises(AuthenticationFailed):
            SupabaseJWTAuthentication().authenticate(self.request())

    @override_settings(SUPABASE_URL=SUPABASE)
    @patch("apps.users.authentication.jwt.decode")
    @patch("apps.users.authentication._get_jwks_client")
    def test_a_token_without_an_email_is_refused(self, get_client, decode):
        get_client.return_value.get_signing_key_from_jwt.return_value = Mock(key="key")
        decode.return_value = {"sub": self.uid}

        with self.assertRaises(AuthenticationFailed):
            SupabaseJWTAuthentication().authenticate(self.request())

    @override_settings(
        SUPABASE_URL=SUPABASE, DJANGO_SUPERUSER_EMAIL="admin@example.com"
    )
    @patch("apps.users.authentication.jwt.decode")
    @patch("apps.users.authentication._get_jwks_client")
    def test_the_configured_admin_email_is_promoted(self, get_client, decode):
        user = get_user_model().objects.create_user(
            email="admin@example.com",
            username="admin",
            supabase_uid=self.uid,
        )
        get_client.return_value.get_signing_key_from_jwt.return_value = Mock(key="key")
        decode.return_value = {"sub": self.uid, "email": "admin@example.com"}

        authenticated, _ = SupabaseJWTAuthentication().authenticate(self.request())

        authenticated.refresh_from_db()
        self.assertEqual(authenticated.pk, user.pk)
        self.assertTrue(authenticated.is_staff)
        self.assertTrue(authenticated.is_superuser)

    @override_settings(SUPABASE_URL=SUPABASE)
    @patch("apps.users.authentication.jwt.decode")
    @patch("apps.users.authentication._get_jwks_client")
    def test_a_blank_username_and_avatar_are_backfilled(self, get_client, decode):
        user = get_user_model().objects.create_user(
            email="user@example.com",
            username="placeholder",
            supabase_uid=self.uid,
        )
        get_user_model().objects.filter(pk=user.pk).update(username="")
        get_client.return_value.get_signing_key_from_jwt.return_value = Mock(key="key")
        decode.return_value = {
            "sub": self.uid,
            "email": "user@example.com",
            "user_metadata": {
                "user_name": "fresh-name",
                "avatar_url": "https://example.com/a.png",
            },
        }

        authenticated, _ = SupabaseJWTAuthentication().authenticate(self.request())

        authenticated.refresh_from_db()
        self.assertEqual(authenticated.username, "fresh-name")
        self.assertEqual(authenticated.avatar_url, "https://example.com/a.png")

    @override_settings(SUPABASE_URL=SUPABASE)
    @patch("apps.users.authentication.jwt.decode")
    @patch("apps.users.authentication._get_jwks_client")
    def test_a_taken_username_gets_a_suffix(self, get_client, decode):
        get_user_model().objects.create_user(
            email="other@example.com", username="taken"
        )
        user = get_user_model().objects.create_user(
            email="user@example.com",
            username="placeholder",
            supabase_uid=self.uid,
        )
        get_user_model().objects.filter(pk=user.pk).update(username="")
        get_client.return_value.get_signing_key_from_jwt.return_value = Mock(key="key")
        decode.return_value = {
            "sub": self.uid,
            "email": "user@example.com",
            "user_metadata": {"user_name": "taken"},
        }

        authenticated, _ = SupabaseJWTAuthentication().authenticate(self.request())

        authenticated.refresh_from_db()
        self.assertTrue(authenticated.username.startswith("taken_"))

    @override_settings(SUPABASE_URL=SUPABASE)
    @patch("apps.users.authentication.jwt.decode")
    @patch("apps.users.authentication._get_jwks_client")
    def test_a_disabled_account_is_refused(self, get_client, decode):
        user = get_user_model().objects.create_user(
            email="user@example.com",
            username="user",
            supabase_uid=self.uid,
            is_active=False,
        )
        get_client.return_value.get_signing_key_from_jwt.return_value = Mock(key="key")
        decode.return_value = {"sub": self.uid, "email": user.email}

        with self.assertRaises(AuthenticationFailed):
            SupabaseJWTAuthentication().authenticate(self.request())

    def test_the_jwks_client_points_at_the_supabase_endpoint(self):
        client = _get_jwks_client(SUPABASE)

        self.assertIn("/auth/v1/.well-known/jwks.json", client.uri)


@override_settings(SESSION_ACTIVE_WINDOW_MINUTES=30)
class UserViewCoverageTests(APITestCase):
    def setUp(self):
        User = get_user_model()
        self.user = User.objects.create_user(
            email="user@example.com", username="user", password="password"
        )
        self.other = User.objects.create_user(
            email="other@example.com", username="other", password="password"
        )
        self.admin = User.objects.create_superuser(
            email="admin@example.com", username="admin", password="password"
        )
        self.factory = RequestFactory()

    def test_an_illegal_session_key_is_refused(self):
        self.client.force_authenticate(self.user)

        response = self.client.post(
            "/api/auth/session/", {"session_key": "not a valid key!"}, format="json"
        )

        self.assertEqual(response.status_code, 400)

    def test_a_malformed_forwarded_address_is_ignored(self):
        request = self.factory.get("/", REMOTE_ADDR="not-an-address")

        self.assertIsNone(_client_ip(request))

    def test_a_raced_insert_falls_back_to_the_existing_row(self):
        session = UserSession.objects.create(user=self.user, session_key="session-1")
        request = self.factory.get("/", REMOTE_ADDR="1.2.3.4", HTTP_USER_AGENT="Agent")
        request.user = self.user

        with (
            patch(
                "apps.users.views.UserSession.objects.get_or_create",
                side_effect=IntegrityError("duplicate"),
            ),
            patch("apps.users.views.UserSession.objects.get", return_value=session),
        ):
            recorded, created = _record_session(request, "session-1")

        self.assertFalse(created)
        self.assertEqual(recorded.pk, session.pk)

    def test_a_heartbeat_fills_missing_client_details(self):
        session = UserSession.objects.create(
            user=self.user, session_key="session-2", ip_address=None, user_agent=""
        )
        request = self.factory.get(
            "/",
            REMOTE_ADDR="1.2.3.4",
            HTTP_USER_AGENT="Browser",
        )
        request.user = self.user

        recorded, created = _record_session(request, "session-2")

        self.assertFalse(created)
        recorded.refresh_from_db()
        self.assertEqual(recorded.ip_address, "1.2.3.4")
        self.assertEqual(recorded.user_agent, "Browser")

    def test_logging_out_an_unknown_session_is_a_noop(self):
        self.client.force_authenticate(self.user)

        response = self.client.post(
            "/api/auth/session/logout/", {"session_key": "unknown"}, format="json"
        )

        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data["ended"])

    def test_logging_out_another_accounts_session_is_forbidden(self):
        UserSession.objects.create(user=self.other, session_key="other-key")
        self.client.force_authenticate(self.user)

        response = self.client.post(
            "/api/auth/session/logout/", {"session_key": "other-key"}, format="json"
        )

        self.assertEqual(response.status_code, 403)

    def test_unbanning_an_account_that_is_not_banned_is_a_noop(self):
        self.client.force_authenticate(self.admin)

        response = self.client.post(f"/api/auth/users/{self.user.pk}/unban/")

        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data["is_banned"])

    def test_user_and_session_string_representations(self):
        session = UserSession.objects.create(user=self.user, session_key="session-3")

        self.assertEqual(str(self.user), "user@example.com")
        self.assertIn("user@example.com", str(session))

    def test_a_closed_without_logout_session_stops_at_its_last_heartbeat(self):
        last_seen = timezone.now() - timedelta(days=1)
        session = UserSession.objects.create(
            user=self.user,
            session_key="session-4",
            logged_in_at=last_seen - timedelta(seconds=3600),
            last_seen_at=last_seen,
        )

        data = UserSessionSerializer(session).data

        self.assertEqual(data["duration_seconds"], 3600)
