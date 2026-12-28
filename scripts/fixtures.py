"""Create original synthetic review packets. Run from the project root."""
from pathlib import Path
import json

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

root = Path(__file__).resolve().parents[1] / "public" / "samples"
root.mkdir(parents=True, exist_ok=True)

examples = [
    {
        "id": "TN-1042", "label": "Harborline Supply Co.", "broker": "Mason & Field Brokerage",
        "coverages": ["property", "gl"], "industry": "Wholesale distribution", "state": "IL",
        "building": "Masonry", "application": 9_800_000, "schedule": 10_400_000,
        "claims": "", "age": 29, "description": "Conflicting property values in a combined packet",
    },
    {
        "id": "TN-1041", "label": "Ridgeway Components LLC", "broker": "Barton Risk Partners",
        "coverages": ["property"], "industry": "Light manufacturing", "state": "OH",
        "building": "Masonry", "application": 10_000_000, "schedule": 10_000_000,
        "claims": "No losses reported", "age": 23, "description": "Complete application at $10M authority",
    },
    {
        "id": "TN-1040", "label": "Cedar Point Distribution", "broker": "Union Commercial Brokers",
        "coverages": ["property"], "industry": "Warehousing", "state": "FL",
        "building": "Masonry", "application": 4_000_000, "schedule": 4_000_000,
        "claims": "No losses reported", "age": 47, "description": "Verified operating state hits the synthetic exclusion",
    },
    {
        "id": "TN-1039", "label": "Northline Consulting Group", "broker": "Mason & Field Brokerage",
        "coverages": ["gl"], "industry": "Professional services", "state": "PA",
        "building": "", "application": None, "schedule": None,
        "claims": "No losses reported", "age": 113, "description": "General liability only",
    },
    {
        "id": "TN-1038", "label": "Summit Assembly Works", "broker": "Barton Risk Partners",
        "coverages": ["property"], "industry": "Light manufacturing", "state": "IN",
        "building": "Frame", "application": 5_600_000, "schedule": 5_600_000,
        "claims": "No losses reported", "age": 171, "description": "Frame construction requires an exception referral",
    },
]

def pdf(path, title, name, lines):
    document = canvas.Canvas(str(path), pagesize=letter, pageCompression=True)
    document.setTitle(title)
    document.setAuthor("Tarnfield synthetic underwriting demo")
    document.setFillColor(colors.HexColor("#172c4b"))
    document.rect(0, 694, 612, 98, fill=1, stroke=0)
    document.setFillColor(colors.white)
    document.setFont("Helvetica-Bold", 22)
    document.drawString(48, 745, title)
    document.setFont("Helvetica", 11)
    document.drawString(49, 720, name)
    document.setFillColor(colors.HexColor("#172c4b"))
    document.setFont("Helvetica", 11)
    for index, line in enumerate(lines):
        document.drawString(48, 651 - 23 * index, line)
    document.setFont("Helvetica-Oblique", 9)
    document.drawString(48, 50, "Synthetic demonstration material. No real insured or broker data.")
    document.save()

manifest = []
ground_truth = {}
for item in examples:
    folder = root / item["id"]
    folder.mkdir(exist_ok=True)
    labels = ", ".join({"property": "Commercial Property", "gl": "General Liability"}[key] for key in item["coverages"])
    application = [
        f"Named insured: {item['label']}", f"Broker: {item['broker']}", f"Requested coverage: {labels}",
        f"Business activity: {item['industry']}", f"Operating state: {item['state']}",
        f"Primary location: 100 Sample Trade Lane, {item['state']}",
    ]
    if item["building"]:
        application.append(f"Building type: {item['building']}")
    if item["application"]:
        application.append(f"Total insured value: ${item['application']:,}")
    pdf(folder / "Application.pdf", "Commercial insurance application", item["label"], application)
    names = ["Application.pdf"]
    if item["schedule"]:
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Location schedule"
        sheet.append(["Location", "State", "Building type", "Insured value (USD)"])
        sheet.append(["100 Sample Trade Lane", item["state"], item["building"], item["schedule"]])
        sheet.append([None])
        sheet.append(["Total insured value", None, None, item["schedule"]])
        for cell in sheet[1]:
            cell.font = Font(color="FFFFFF", bold=True)
            cell.fill = PatternFill("solid", fgColor="172C4B")
        for key, width in {"A": 31, "B": 14, "C": 22, "D": 22}.items():
            sheet.column_dimensions[key].width = width
        for coordinate in ["D2", "D4"]:
            sheet[coordinate].number_format = '"$"#,##0'
        workbook.save(folder / "Location-schedule.xlsx")
        names.append("Location-schedule.xlsx")
    if item["claims"]:
        pdf(folder / "Claims-history.pdf", "Claims experience summary", item["label"], [
            f"Named insured: {item['label']}", "Period: Past five years", f"Claims history: {item['claims']}",
        ])
        names.append("Claims-history.pdf")
    pdf(folder / "Broker-cover-note.pdf", "Broker cover note", item["broker"], [
        f"Named insured: {item['label']}", f"Requested coverage: {labels}",
        "Please confirm receipt and advise if underwriting needs more information.",
    ])
    names.append("Broker-cover-note.pdf")
    if item["id"] == "TN-1042":
        pdf(folder / "Broker-confirmation.pdf", "Broker confirmation", item["broker"], [
            f"Named insured: {item['label']}", "Question: Which insured value should underwriting use?",
            "Confirmed total insured value: $10,400,000",
            "The schedule is current. The application shows an earlier value.",
        ])
    manifest.append({key: item[key] for key in ("id", "label", "broker", "coverages", "age", "description")} | {"files": names})
    ground_truth[item["id"]] = {key: item[key] for key in ("industry", "state", "building", "application", "schedule", "claims")}

(root / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
(Path(__file__).resolve().parents[1] / "fixtures" / "expected.json").write_text(json.dumps(ground_truth, indent=2) + "\n")
