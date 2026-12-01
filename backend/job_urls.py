"""A stable key for a job link, so the same vacancy opened from different places matches.

The browser extension asks "is this page already in my tracker?". Links to one vacancy
differ in tracking parameters, `www.`, trailing slashes, city subdomains (almaty.hh.kz)
and LinkedIn's slug / `currentJobId` forms. All of those collapse to one key.
"""
import re
from urllib.parse import parse_qsl, unquote, urlencode, urlparse

# Parameters that only say where the visitor came from, never which page it is.
TRACKING_PARAMS = {
    "trackingid", "refid", "trk", "trkinfo", "hhtmfrom", "hhtmfromlabel", "from", "query",
    "ref", "source", "gh_src", "lever-source", "fbclid", "gclid", "yclid", "mc_cid", "mc_eid",
}

_HH_HOST = re.compile(r"(^|\.)hh\.(kz|ru)$")
_HH_VACANCY = re.compile(r"^/vacancy/(\d+)")
_LINKEDIN_VIEW = re.compile(r"^/jobs/view/(?:.*-)?(\d+)$")


def job_url_key(url: str) -> str:
    url = (url or "").strip()
    if "://" not in url:
        url = "https://" + url
    try:
        parsed = urlparse(url)
        host = (parsed.hostname or "").lower().removeprefix("www.")
    except ValueError:  # e.g. "http://[bad"
        return url.lower()
    path = unquote(parsed.path).rstrip("/")  # a pasted Cyrillic path and the browser's %D0... form are one page
    params = parse_qsl(parsed.query, keep_blank_values=True)

    if _HH_HOST.search(host) and (m := _HH_VACANCY.match(path)):
        return f"hh:{m.group(1)}"

    if host == "linkedin.com" or host.endswith(".linkedin.com"):
        if m := _LINKEDIN_VIEW.match(path):
            return f"linkedin:{m.group(1)}"
        current = dict(params).get("currentJobId")  # job pane on the search page
        if current and current.isdigit():
            return f"linkedin:{current}"

    kept = sorted(
        (k, v) for k, v in params
        if not k.lower().startswith("utm_") and k.lower() not in TRACKING_PARAMS
    )
    return f"{host}{path}" + (f"?{urlencode(kept)}" if kept else "")
