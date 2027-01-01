"""Taking apart addresses that come from outside, without raising on the ones that are none."""

import unicodedata
from urllib.parse import SplitResult, urlsplit

import httpx


def split_url(url: str) -> SplitResult | None:
    """`urlsplit`, or None for text that is no address: control characters (`urlsplit` silently
    drops some and keeps others), or a malformed host or port, on which it raises."""
    if any(unicodedata.category(c) == "Cc" for c in url):
        return None
    try:
        parts = urlsplit(url)
        _ = parts.port  # read late: "host:99999" raises only here
    except ValueError:
        return None
    return parts


def split_request_url(url: str) -> SplitResult | None:
    """`split_url` for an address this server will call: also None for a host name httpx
    refuses (an invalid international domain), which would only raise at request time."""
    parts = split_url(url)
    if parts is None:
        return None
    try:
        _ = httpx.URL(url).host
    except httpx.InvalidURL, UnicodeError:
        return None
    return parts
