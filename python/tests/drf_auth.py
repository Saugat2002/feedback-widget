from django.contrib.auth.models import User
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import PermissionDenied


class HeaderAuth(BaseAuthentication):
    """Like a JWT-cookie class: a user from a header, and unsafe requests must carry
    X-Requested-With (the app's own CSRF defence)."""

    def authenticate(self, request):
        name = request.META.get("HTTP_X_TEST_USER")
        if not name:
            return None
        if not request.META.get("HTTP_X_REQUESTED_WITH"):
            raise PermissionDenied("Missing X-Requested-With header.")
        return User.objects.get(username=name), None
