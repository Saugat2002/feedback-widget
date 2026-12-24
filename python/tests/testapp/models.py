from django.db import models


class Note(models.Model):
    """Stands in for an app's own feedback table."""

    message = models.TextField()
    screenshot = models.CharField(max_length=300, blank=True)
    username = models.CharField(max_length=150, blank=True)
