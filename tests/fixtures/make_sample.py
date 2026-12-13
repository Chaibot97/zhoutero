"""Generate a small original, deterministic PDF. No network or user data."""
from pathlib import Path
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.colors import HexColor

out = Path(__file__).with_name("sample.pdf")
pdf = Canvas(str(out), pagesize=(510, 660), invariant=1)
pdf.setTitle("A reading experiment")
pages = [
    ("Research question", "Does a second reading help recall?",
     "Two groups read the same passage under a fixed time budget.",
     "Only the second group was allowed to revisit the text."),
    ("Observations", "What did the groups remember?",
     "The second group recalled two more details on average.",
     "The sample was small and long-term retention was not measured."),
]
for i, (section, title, first, last) in enumerate(pages, 1):
    pdf.setFillColor(HexColor("#116357"))
    pdf.rect(44, 600, 22, 4, stroke=0, fill=1)
    pdf.setFont("Helvetica-Bold", 10)
    pdf.drawString(44, 572, "READING LAB     /     " + section.upper())
    pdf.setFillColor(HexColor("#142838"))
    pdf.setFont("Times-Bold", 25)
    pdf.drawString(44, 508, title)
    pdf.setFont("Times-Roman", 14)
    pdf.drawString(44, 455, first)
    pdf.drawString(44, 420, last)
    pdf.setFillColor(HexColor("#406657"))
    pdf.setFont("Helvetica", 10)
    pdf.drawString(44, 65, "Illustrative data only")
    pdf.drawRightString(466, 65, "Printed page " + str(i + 6))
    pdf.showPage()
pdf.save()
