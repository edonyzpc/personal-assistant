#!/usr/bin/env python3
"""Fetch the manifest's first-party public pages without API keys."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlparse
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import argparse
import hashlib
import json

MAX_BYTES = 2_200_000
TIMEOUT_SECONDS = 35
ALLOWED_HOSTS = {"www.alibabacloud.com", "help.aliyun.com", "developers.openai.com"}


def fetch_one(entry, raw_root, reuse_existing):
    suffix = Path(urlparse(entry["url"]).path).suffix or ".html"
    relative = Path(entry.get("file") or (
        f"raw/{entry['provider']}_{entry['id'].replace('/', '__')}{suffix}"
    ))
    destination = raw_root / relative.name
    result = {
        "provider": entry["provider"],
        "id": entry["id"],
        "url": entry["url"],
    }
    if not entry["url"].startswith("https://") or urlparse(entry["url"]).hostname not in ALLOWED_HOSTS:
        result.update({
            "http": "000",
            "effectiveUrl": entry["url"],
            "error": "source host is not first-party",
        })
        return result

    if reuse_existing and destination.exists():
        data = destination.read_bytes()
        if hashlib.sha256(data).hexdigest() == entry.get("sha256"):
            result.update({
                "http": "200",
                "effectiveUrl": entry.get("effectiveUrl", entry["url"]),
                "file": str(relative),
                "sha256": entry["sha256"],
            })
            return result

    request = Request(entry["url"], headers={"User-Agent": "personal-assistant-catalog-maintenance"})
    try:
        with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            effective_url = response.geturl()
            if not effective_url.startswith("https://"):
                raise URLError("destination is not HTTPS")
            if urlparse(effective_url).hostname not in ALLOWED_HOSTS:
                raise URLError("redirected away from first-party hosts")
            content_length = response.headers.get("Content-Length")
            if content_length is not None and int(content_length) > MAX_BYTES:
                raise URLError("response exceeds the size limit")
            data = response.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES:
                raise URLError("response exceeds the size limit")
            destination.write_bytes(data)
            result.update({
                "http": str(response.status),
                "effectiveUrl": effective_url,
                "file": str(relative),
                "sha256": hashlib.sha256(data).hexdigest(),
            })
    except HTTPError as error:
        result.update({"http": str(error.code), "effectiveUrl": entry["url"], "error": str(error)})
    except (URLError, OSError, ValueError) as error:
        result.update({"http": "000", "effectiveUrl": entry["url"], "error": str(error)})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=Path(__file__).with_name("downloads-v1.json"))
    parser.add_argument("--work-dir", type=Path, required=True,
                        help="directory in which raw/ and downloads.json are written")
    parser.add_argument("--reuse-existing", action="store_true",
                        help="reuse matching files already present in work-dir/raw")
    args = parser.parse_args()

    entries = json.loads(args.manifest.read_text(encoding="utf-8"))
    raw_root = args.work_dir / "raw"
    raw_root.mkdir(parents=True, exist_ok=True)

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda entry: fetch_one(entry, raw_root, args.reuse_existing), entries))
    args.work_dir.joinpath("downloads.json").write_text(
        json.dumps(results, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    successful = sum("sha256" in result for result in results)
    print(f"Public pages fetched {successful} of {len(results)}")
    for result in results:
        if "error" in result:
            print(result["provider"], result["id"], result["http"], result["error"])


if __name__ == "__main__":
    main()
