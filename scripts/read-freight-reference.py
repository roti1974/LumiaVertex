"""Extract the board and reproducible worksheet aggregates without opening executable content."""

from datetime import date, datetime
import json
from pathlib import Path
import re
from statistics import median
import sys
from xml.etree import ElementTree
from zipfile import ZipFile

import openpyxl


folder = Path(sys.argv[1])
board_name = "AI Automation Roadmap.html"
board_html = (folder / board_name).read_text(encoding="utf-8-sig")
state = re.search(r'<script type="application/json" id="state">(.*?)</script>', board_html, re.S)
if not state:
    raise ValueError("Missing roadmap state")
board = json.loads(state[1])
workbooks = sorted(folder.glob("*.xlsx"))
documents = sorted([*folder.glob("*.md"), *folder.glob("*.docx")])


def document_excerpt(path):
    if path.suffix == ".md":
        return path.read_text(encoding="utf-8-sig")[:18000]
    with ZipFile(path) as package:
        root = ElementTree.fromstring(package.read("word/document.xml"))
    return "\n".join("".join(p.itertext()) for p in root.findall(".//{*}p"))[:18000]


metrics = []
workbook_catalog = []
for path in workbooks:
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        workbook_catalog.append({"file": path.name, "sheets": wb.sheetnames})
        if "11 Opportunity list" not in wb.sheetnames:
            continue
        sheet = wb["11 Opportunity list"]
        rows = iter(sheet.values)
        headers = next(rows)
        if "Opportunity ID" not in headers or "Created" not in headers:
            raise ValueError("Opportunity worksheet is missing its record identifier or date")
        key = headers.index("Opportunity ID")
        created = headers.index("Created")
        fields = {
            "Hours to first contact attempt": "Median time to first contact attempt",
            "Hours to first real contact": "Median time to first real contact",
            "Hours to cost table": "Median time to cost table",
            "Hours cost table → price sent": "Median time from cost table to price sent",
            "Hours to customer response": "Median time to customer response",
        }
        columns = {headers.index(field): (field, label) for field, label in fields.items() if field in headers}
        observed = {idx: [] for idx in columns}
        count = 0
        dates = []
        ids = set()
        for row in rows:
            if row[key] in (None, ""):
                continue
            if row[key] in ids:
                raise ValueError("Opportunity worksheet contains a duplicate opportunity ID")
            ids.add(row[key])
            count += 1
            if isinstance(row[created], (date, datetime)):
                dates.append(row[created].isoformat()[:10])
            for idx in columns:
                value = row[idx]
                if type(value) in (float, int) and 0 <= value < float("inf"):
                    observed[idx].append(value)
        for idx, (field, label) in columns.items():
            values = observed[idx]
            if values:
                metrics.append(dict(
                    label=label, value=round(median(values), 2), unit="hours", eligible=len(values),
                    total=count, file=path.name, sheet=sheet.title, field=field,
                    calculation="Median of numeric nonnegative durations for rows with an opportunity ID",
                    fromDate=min(dates) if dates else None, throughDate=max(dates) if dates else None,
                ))
    finally:
        wb.close()

context = {
    "board": {key: board.get(key) for key in ("intro", "foot", "flowIntro", "flow")},
    "documents": [{"name": path.name, "text": document_excerpt(path)} for path in documents],
    "metrics": metrics,
    "workbooks": workbook_catalog,
}
assert metrics, "No supported worksheet metrics found"
print(json.dumps({"cards": board["items"], "context": context,
                  "files": [board_name, *[p.name for p in workbooks + documents]]}))
