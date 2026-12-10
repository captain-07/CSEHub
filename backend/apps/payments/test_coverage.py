"""Coverage-focused tests for the payments app.

Provider calls are patched at `apps.payments.gateway`, so nothing here reaches
Razorpay. The webhook tests patch signature verification because the real HMAC
path is already covered by the behavioural suite.
"""

import json
from decimal import Decimal
from unittest.mock import patch

from django.contrib import admin
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APITestCase
from razorpay.errors import (
    BadRequestError,
    GatewayError,
    ServerError,
    SignatureVerificationError,
)

from apps.articles.models import Article, Category

from . import gateway
from .admin import PaymentEventAdmin
from .gateway import PaymentGatewayError
from .models import PaymentEvent, Purchase
from .serializers import MyPurchasesSerializer
from .views import _apply_event, _find_article

CONFIGURED = dict(
    RAZORPAY_KEY_ID="rzp_test_key",
    RAZORPAY_KEY_SECRET="api-secret",
    RAZORPAY_WEBHOOK_SECRET="endpoint-secret",
)


class GatewayCoverageTests(TestCase):
    @override_settings(RAZORPAY_KEY_ID="", RAZORPAY_KEY_SECRET="")
    def test_client_requires_configuration(self):
        with self.assertRaises(PaymentGatewayError):
            gateway._client()

    @override_settings(**CONFIGURED)
    @patch("apps.payments.gateway.razorpay.Client")
    def test_create_order_builds_the_payload(self, client):
        client.return_value.order.create.return_value = {"id": "order_1"}

        order = gateway.create_order(14900, "r" * 60, {"article": 7})

        self.assertEqual(order, {"id": "order_1"})
        payload = client.return_value.order.create.call_args.args[0]
        self.assertEqual(payload["amount"], 14900)
        self.assertEqual(payload["currency"], "INR")
        self.assertEqual(len(payload["receipt"]), 40)
        self.assertEqual(payload["notes"], {"article": "7"})
        self.assertEqual(payload["payment_capture"], 1)

    @override_settings(**CONFIGURED)
    @patch("apps.payments.gateway.razorpay.Client")
    def test_create_order_translates_provider_errors(self, client):
        for error in (BadRequestError(), ServerError(), GatewayError()):
            client.return_value.order.create.side_effect = error
            with self.assertRaises(PaymentGatewayError):
                gateway.create_order(100, "receipt")

    @override_settings(**CONFIGURED)
    @patch("apps.payments.gateway.razorpay.Client")
    def test_create_order_translates_a_network_error(self, client):
        client.return_value.order.create.side_effect = OSError("network")

        with self.assertRaises(PaymentGatewayError):
            gateway.create_order(100, "receipt")

    @override_settings(**CONFIGURED)
    @patch("apps.payments.gateway.razorpay.Client")
    def test_create_order_rejects_an_empty_response(self, client):
        client.return_value.order.create.return_value = {}

        with self.assertRaises(PaymentGatewayError):
            gateway.create_order(100, "receipt")

    @override_settings(**CONFIGURED)
    @patch("apps.payments.gateway.razorpay.Client")
    def test_fetch_payment_translates_errors(self, client):
        client.return_value.payment.fetch.side_effect = ServerError()

        with self.assertRaises(PaymentGatewayError):
            gateway.fetch_payment("pay_1")

    @override_settings(**CONFIGURED)
    @patch("apps.payments.gateway.razorpay.Client")
    def test_verify_payment_treats_a_bad_signature_as_false(self, client):
        client.return_value.utility.verify_payment_signature.side_effect = (
            SignatureVerificationError()
        )

        self.assertFalse(gateway.verify_payment({}))

    @override_settings(RAZORPAY_WEBHOOK_SECRET="")
    def test_verify_webhook_requires_its_own_secret(self):
        with self.assertRaises(PaymentGatewayError):
            gateway.verify_webhook(b"{}", "signature")


@override_settings(**CONFIGURED)
class PaymentsViewCoverageTests(APITestCase):
    def setUp(self):
        User = get_user_model()
        self.user = User.objects.create_user(
            email="reader@example.com", username="reader", password="password"
        )
        self.article = Article.objects.create(
            title="Paid",
            slug="paid-article",
            content={"blocks": []},
            is_published=True,
            is_paid=True,
            price=Decimal("149.00"),
        )
        self.purchase = Purchase.objects.create(
            user=self.user,
            article=self.article,
            amount_paise=14900,
            provider_order_id="order_1",
        )
        self.client.force_authenticate(self.user)

    def verify_payload(self):
        return {
            "razorpay_order_id": "order_1",
            "razorpay_payment_id": "pay_1",
            "razorpay_signature": "signature",
        }

    def test_find_article_falls_back_to_the_primary_key(self):
        self.assertEqual(_find_article(str(self.article.pk)), self.article)

    def test_verification_is_unavailable_without_credentials(self):
        with patch("apps.payments.views.gateway.is_configured", return_value=False):
            response = self.client.post(
                "/api/payments/verify/", self.verify_payload(), format="json"
            )

        self.assertEqual(response.status_code, 503)

    def test_verification_translates_a_gateway_error(self):
        with (
            patch("apps.payments.views.gateway.is_configured", return_value=True),
            patch(
                "apps.payments.views.gateway.verify_payment",
                side_effect=PaymentGatewayError("down"),
            ),
        ):
            response = self.client.post(
                "/api/payments/verify/", self.verify_payload(), format="json"
            )

        self.assertEqual(response.status_code, 503)

    def test_verification_survives_an_unreachable_second_opinion(self):
        with (
            patch("apps.payments.views.gateway.is_configured", return_value=True),
            patch("apps.payments.views.gateway.verify_payment", return_value=True),
            patch(
                "apps.payments.views.gateway.fetch_payment",
                side_effect=PaymentGatewayError("down"),
            ),
        ):
            response = self.client.post(
                "/api/payments/verify/", self.verify_payload(), format="json"
            )

        self.assertEqual(response.status_code, 200)
        self.purchase.refresh_from_db()
        self.assertEqual(self.purchase.status, Purchase.STATUS_PAID)

    def post_webhook(self, body):
        return self.client.post(
            "/api/payments/webhook/razorpay/",
            data=body,
            content_type="application/json",
            HTTP_X_RAZORPAY_SIGNATURE="signature",
            HTTP_X_RAZORPAY_EVENT_ID="event_1",
        )

    def test_webhook_translates_a_gateway_error(self):
        with patch(
            "apps.payments.views.gateway.verify_webhook",
            side_effect=PaymentGatewayError("down"),
        ):
            response = self.post_webhook(json.dumps({"event": "payment.captured"}))

        self.assertEqual(response.status_code, 503)

    def test_webhook_rejects_malformed_json(self):
        with patch("apps.payments.views.gateway.verify_webhook", return_value=True):
            response = self.post_webhook("not json")

        self.assertEqual(response.status_code, 400)

    def test_webhook_answers_500_when_applying_fails(self):
        with (
            patch("apps.payments.views.gateway.verify_webhook", return_value=True),
            patch("apps.payments.views._apply_event", side_effect=RuntimeError("boom")),
        ):
            response = self.post_webhook(json.dumps({"event": "payment.captured"}))

        self.assertEqual(response.status_code, 500)
        self.assertIsNone(PaymentEvent.objects.get(event_id="event_1").processed_at)

    def test_apply_event_ignores_a_capture_without_an_order(self):
        payload = {"payload": {"payment": {"entity": {}}}}

        self.assertFalse(_apply_event("payment.captured", payload))

    def test_apply_event_ignores_a_refund_without_a_payment(self):
        payload = {"payload": {"refund": {"entity": {}}}}

        self.assertFalse(_apply_event("refund.processed", payload))


class PurchaseModelCoverageTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.user = User.objects.create_user(
            email="reader@example.com", username="reader"
        )
        self.article = Article.objects.create(
            title="Paid",
            slug="paid-article",
            content={"blocks": []},
            is_published=True,
            is_paid=True,
            price=Decimal("10.00"),
        )

    def purchase(self, status=Purchase.STATUS_CREATED):
        return Purchase.objects.create(
            user=self.user,
            article=self.article,
            amount_paise=1000,
            status=status,
        )

    def test_purchase_string_representation(self):
        purchase = self.purchase()

        self.assertEqual(
            str(purchase), f"{self.user.pk}:{self.article.pk} {Purchase.STATUS_CREATED}"
        )

    def test_refunding_an_already_refunded_purchase_is_a_noop(self):
        purchase = self.purchase(status=Purchase.STATUS_REFUNDED)

        self.assertFalse(purchase.mark_refunded())

    def test_a_settled_purchase_cannot_be_marked_failed(self):
        purchase = self.purchase(status=Purchase.STATUS_PAID)

        self.assertFalse(purchase.mark_failed())

    def test_payment_event_string_representation(self):
        event = PaymentEvent.objects.create(
            event_id="event_1", event_type="payment.captured", payload={}
        )

        self.assertEqual(str(event), "payment.captured (event_1)")

    def test_purchased_article_without_a_category_serialises_null(self):
        data = MyPurchasesSerializer(self.purchase()).data

        self.assertIsNone(data["category"])

    def test_purchased_article_with_a_category_serialises_it(self):
        category = Category.objects.create(name="DSA", slug="dsa")
        self.article.category = category
        self.article.save(update_fields=["category"])

        data = MyPurchasesSerializer(self.purchase()).data

        self.assertEqual(
            data["category"],
            {"id": category.id, "name": "DSA", "slug": "dsa"},
        )

    def test_payment_events_cannot_be_added_through_the_admin(self):
        model_admin = PaymentEventAdmin(PaymentEvent, admin.site)

        self.assertFalse(model_admin.has_add_permission(None))
