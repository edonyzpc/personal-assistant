#!/usr/bin/env python3
"""Extract reviewed capacities from the fetched first-party public pages."""

from pathlib import Path
from collections import Counter
import argparse
import hashlib
import html
import json
import re
from datetime import date

HEADINGS = re.compile(r"<(h[1-6])\b[^>]*>(.*?)</\1>", re.I | re.S)
ROWS = re.compile(r"<tr\b[^>]*>(.*?)</tr>", re.I | re.S)
CELLS = re.compile(r"<t[hd]\b[^>]*>(.*?)</t[hd]>", re.I | re.S)
REGIONS = {
    "华北 2（北京）": "dashscope-cn", "华北2（北京）": "dashscope-cn",
    "新加坡": "dashscope-intl", "singapore": "dashscope-intl",
    "china (beijing)": "dashscope-cn", "north china 2 (beijing)": "dashscope-cn",
}
LABELS = {
    "上下文长度": "contextWindowTokens", "context window": "contextWindowTokens",
    "context length": "contextWindowTokens", "最大输入长度": "maxInputTokens",
    "max input length": "maxInputTokens", "maximum input length": "maxInputTokens",
    "maximum input": "maxInputTokens", "最大输出长度": "maxOutputTokens",
    "max output length": "maxOutputTokens", "maximum output length": "maxOutputTokens",
    "maximum output": "maxOutputTokens",
}


def clean(fragment):
    return " ".join(html.unescape(re.sub("<[^>]*>", " ", fragment)).split())


def val(value):
    if not re.fullmatch(r"(?:[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)", value):
        return None
    return int(value.replace(",", ""))


def get_sections(raw):
    return [(item[1].lower(), clean(item[2]), item.start(), item.end()) for item in HEADINGS.finditer(raw)]


def collect_alibaba(entry, raw):
    raw = re.sub(r"<script\b[^>]*>.*?</script>", "", raw, flags=re.S | re.I)
    model = entry["id"]
    headings = get_sections(raw)
    if not any(level == "h1" and re.search(r"(?<![\w.-])" + re.escape(model) + r"(?![\w.-])", text)
               for level, text, _, _ in headings):
        return []

    # A parent page can contain complete snapshot-specific sections.
    snapshot = next((start for level, text, start, _ in headings
                     if level == "h2" and re.search("snapshot", text, re.I)), len(raw))
    blocks = [(model, raw[:snapshot])]
    subsections = [
        (text, start) for level, text, start, _ in headings
        if level == "h3" and start >= snapshot
        and re.fullmatch(r"[A-Za-z\d_./-]+", text, re.I)
        and text.startswith(model.split("-")[0])
    ]
    for index, (text, start) in enumerate(subsections):
        end = subsections[index + 1][1] if index + 1 < len(subsections) else len(raw)
        blocks.append((text, raw[start:end]))

    records = []
    for model_id, block in blocks:
        sections = get_sections(block)
        regions = {REGIONS[text.lower()] for _, text, _, _ in sections if text.lower() in REGIONS}
        rows = [[clean(cell) for cell in CELLS.findall(row)] for row in ROWS.findall(block)]
        text_output = any(
            key.lower() in ("output modality", "output modalities", "输出模态")
            and ("text" in value.lower() or "文本" in value)
            for row in rows for key, value in zip(row, row[1:])
        )
        if not text_output or not regions:
            continue

        limits_start = next((end for _, text, _, end in sections if text.lower() in (
            "context limits", "rate limit & context", "context length limits",
            "context length", "上下文限制"
        )), None)
        if limits_start is None:
            continue
        limits_end = next((start for _, text, start, _ in sections if start >= limits_start), len(block))
        facts = {}
        thinking = {}
        thinking_listed = False
        for row in ROWS.findall(block[limits_start:limits_end]):
            cells = [clean(cell) for cell in CELLS.findall(row)]
            for label, raw_value in zip(cells[::2], cells[1::2]):
                label = label.lower().replace("（思考模式下）", " (thinking mode)")
                base = label.split(" (")[0]
                if base not in LABELS:
                    continue
                is_thinking = "(thinking" in label
                if is_thinking:
                    thinking_listed = True
                value = val(raw_value)
                if value is None:
                    continue
                target = thinking if is_thinking else facts
                key = LABELS[base]
                if key in target and target[key] != value:
                    raise ValueError((model, model_id, key, value, target))
                target[key] = value
        if "contextWindowTokens" not in facts:
            continue
        for region in sorted(regions):
            record = {"route": region, "modelId": model_id, "general": facts}
            if thinking_listed:
                record["thinking"] = thinking
            record["regionEvidence"] = "region named in this exact model section"
            records.append(record)
    return records


def collect_openai(entry, raw, index):
    model = entry["id"]
    if re.search(r"^Model ID: `" + re.escape(model) + r"`", raw, re.M) is None:
        return []
    if re.search(r"^- Output modalities:.*\btext\b", raw, re.M | re.I) is None:
        return []
    protocols = re.findall(r"^\| (Responses|Chat Completions) \| [^|]+ \| Supported \|", raw, re.M)
    if not protocols:
        return []
    details = re.search(r"## Model details\n([\s\S]*?)(?=^## |\Z)", raw, re.M)
    if details is None:
        return []

    facts = {}
    patterns = {
        "contextWindowTokens": r"- ([\d,]+) context window",
        "maxInputTokens": r"- Maximum input tokens: ([\d,]+)",
        "maxOutputTokens": r"- ([\d,]+) max output tokens",
    }
    for key, pattern in patterns.items():
        match = re.search(pattern, details[1], re.I)
        if match and val(match[1]):
            facts[key] = val(match[1])
    if "contextWindowTokens" not in facts:
        return []

    index_line = next((line for line in index.splitlines()
                       if f"](/api/docs/models/{model}.md)" in line), "")
    if not index_line or "Shut down." in index_line:
        return []
    model_ids = {model}
    default_snapshot = re.search(r"^- Default snapshot: `([^`]+)`", details[1], re.M)
    if default_snapshot:
        model_ids.add(default_snapshot[1])
    return [
        {
            "route": "openai", "modelId": model_id, "general": facts,
            "endpoints": protocols,
            "availability": "deprecated" if "Deprecated." in index_line else "listed",
            "scope": "OpenAI API; source dated default snapshot" if model_id != model else "OpenAI API",
        }
        for model_id in sorted(model_ids)
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=Path(__file__).with_name("downloads-v1.json"))
    parser.add_argument("--raw-dir", type=Path, required=True, help="directory containing downloaded page files")
    parser.add_argument("--output", type=Path, default=Path("official-records-refresh.json"))
    parser.add_argument("--observed-date", default=date.today().isoformat())
    args = parser.parse_args()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", args.observed_date):
        parser.error("--observed-date must use YYYY-MM-DD")

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    records = []
    failures = []
    index_path = args.raw_dir / "openai_all.md"
    index = index_path.read_text(encoding="utf-8") if index_path.exists() else ""
    for entry in manifest:
        if entry["id"] in ("all", "model-index", "native-list-contract"):
            continue
        if "file" not in entry:
            failures.append({
                "id": entry["id"], "provider": entry["provider"],
                "reason": "unavailable during fetch", "http": entry.get("http"),
            })
            continue
        page_path = args.raw_dir / Path(entry["file"]).name
        data = page_path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if digest != entry["sha256"]:
            raise ValueError(f"source digest mismatch: {entry['file']}")
        raw = data.decode("utf-8")
        collected = collect_openai(entry, raw, index) if entry["provider"] == "openai" else collect_alibaba(entry, raw)
        if not collected:
            failures.append({
                "id": entry["id"], "provider": entry["provider"],
                "reason": "missing unambiguous ID, current listing, capacity, regional evidence or text-output evidence",
            })
        for record in collected:
            record.update({
                "sourceUrl": entry["effectiveUrl"], "sourceFile": entry["file"],
                "sourceSha256": entry["sha256"], "observedDate": args.observed_date,
            })
            records.append(record)

    unique = {}
    for record in records:
        key = record["route"], record["modelId"]
        if key in unique:
            if any(record.get(mode) != unique[key].get(mode) for mode in ("general", "thinking")):
                raise ValueError(("conflicting facts", key))
        else:
            unique[key] = record
    records = sorted(unique.values(), key=lambda record: (record["route"], record["modelId"]))
    args.output.write_text(
        json.dumps({"version": 1, "records": records, "omittedCandidates": failures},
                   ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print("Region-model pairs", dict(Counter(record["route"] for record in records)),
          "including snapshots; omitted candidates", len(failures))


if __name__ == "__main__":
    main()
