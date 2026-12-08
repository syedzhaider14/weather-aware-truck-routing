from django.urls import include, path, re_path
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView

from planner.views import spa_index

urlpatterns = [
    path("api/", include("planner.urls")),
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path("api/docs/", SpectacularSwaggerView.as_view(url_name="schema"), name="docs"),
    # Everything else is the React app (client-side routing).
    re_path(r"^(?!api/|static/).*$", spa_index, name="spa"),
]
