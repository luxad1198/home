"""Verify printed PDFs: A4, page count, company, VAT, amount and equipment.

Run from repo root: python3 scripts/check-print-pdfs.py [ooo|ip|ip-glazyrin|long]
"""
from pathlib import Path
import re
import sys

from pypdf import PdfReader

ROOT = Path("artifacts/print-pdf")
SCENARIOS = {
    "ooo": ("rtstandard.pdf", "RTPDF01", 1, "24000,00", "НДС22%", "МарковД.Е."),
    "ip": ("zakharov.pdf", "ZKPDF02", 1, "24000,00", "НДС5%", "ЗахаровМ.С."),
    "ip-glazyrin": ("glazyrin.pdf", "GLPDF03", 1, "24000,00", "НДСнеоблагается", "ГлазыринА.А."),
    "long": ("rtstandard-multipage.pdf", "RTPDF04", 2, "42000,00", "НДС22%", "МарковД.Е."),
    "conditions-ooo": ("rtstandard-conditions.pdf", "RTCOND05", 1, "24000,00", "НДС22%", "МарковД.Е."),
    "conditions-ip": ("zakharov-conditions.pdf", "ZKCOND06", 1, "24000,00", "НДС5%", "ЗахаровМ.С."),
    "conditions-ip-glazyrin": ("glazyrin-conditions.pdf", "GLCOND07", 1, "24000,00", "НДСнеоблагается", "ГлазыринА.А."),
    "wrapping-ooo": ("rtstandard-wrapping.pdf", "RTWRAP08", 1, "26000,00", "НДС22%", "МарковД.Е."),
    "wrapping-ip": ("zakharov-wrapping.pdf", "ZKWRAP09", 1, "26000,00", "НДС5%", "ЗахаровМ.С."),
    "wrapping-ip-glazyrin": ("glazyrin-wrapping.pdf", "GLWRAP10", 1, "26000,00", "НДСнеоблагается", "ГлазыринА.А."),
    "wrapping-long": ("rtstandard-wrapping-multipage.pdf", "RTWRAP11", 2, "42000,00", "НДС22%", "МарковД.Е."),
}
CUSTOM_TERMS = {
    "conditions-ooo": (
        "Приёмка", "Проверка серийных номеров и комплектности.",
        "При расхождениях оформляется акт.", "Уведомление",
        "Уведомить заказчика не позднее двух рабочих дней.",
    ),
    "conditions-ip": (
        "Документы:УПД", "УПД и счёт передаются по электронной почте.",
        "Оригиналы направляются отдельным письмом.",
        "Срок ответа", "На обращение отвечают в течение трёх рабочих дней.",
    ),
    "conditions-ip-glazyrin": (
        "2.4.Разгрузка", "Разгрузка оборудования по согласованному графику.",
        "Ответственное лицо встречает транспорт.",
        "3.4.Поддержка", "Консультации по оборудованию в течение трёх рабочих дней.",
    ),
}
# A newline must survive in the ACTUAL printed PDF. Finding both phrases
# after whitespace removal does not prove that the manual break was kept.
MULTILINE_TERMS = {
    "conditions-ooo": (
        "Проверка серийных номеров и комплектности.",
        "При расхождениях оформляется акт.",
    ),
    "conditions-ip": (
        "УПД и счёт передаются по электронной почте.",
        "Оригиналы направляются отдельным письмом.",
    ),
    "conditions-ip-glazyrin": (
        "Разгрузка оборудования по согласованному графику.",
        "Ответственное лицо встречает транспорт.",
    ),
}
A4_WIDTH_PT, A4_HEIGHT_PT = 595.28, 841.89


def check_equipment_rows(text, key, marker, filename):
    """Check name, description, country, quantity, unit price and row total
    within the SAME extracted table row, including across printed A4 pages.
    This protects against a correct grand total masking a corrupt position.
    """
    wrapping = key.startswith("wrapping-")
    count = 19 if key in ("long", "wrapping-long") else 3 if wrapping else 1
    positions = []
    for index in range(count):
        number = index + 1
        name = (
            re.escape(marker) + r"\s+Тестовое\s+оборудование"
            if index == 0
            else r"Дополнительное\s+оборудование\s+" + str(index)
        )
        pattern = rf"(?m)^{number}[ \t]+{name}\b"
        matches = list(re.finditer(pattern, text))
        if len(matches) != 1:
            raise AssertionError(
                f"{filename}: expected one equipment row {number}, got {len(matches)}"
            )
        positions.append(matches[0].start())

    for index, start in enumerate(positions):
        end = positions[index + 1] if index + 1 < count else len(text)
        row = re.sub(r"\s+", "", text[start:end])
        if index == 0:
            description = (
                "Процессор и память", "Вторая строка с дополнительными характеристиками"
            )
            cell_values = "Китай212000,0024000,00"
        else:
            description = ("Описание технических параметров", "гарантийных условий.")
            cell_values = "Россия11000,001000,00"
        if wrapping:
            description = ("Комплект поставки",)
            country = ["ЮжнаяКорея", "СоединённыеШтатыАмерики", "Китай"][index] if index < 3 else "Россия"
            cell_values = country + ("212000,0024000,00" if index == 0 else "11000,001000,00")
        for phrase in description:
            if re.sub(r"\s+", "", phrase) not in row:
                raise AssertionError(
                    f"{filename}: equipment row {index + 1} lost description {phrase!r}"
                )
        if cell_values not in row:
            raise AssertionError(
                f"{filename}: equipment row {index + 1} has wrong "
                "country, quantity, unit price or row total"
            )


def main():
    selected = sys.argv[1:] or list(SCENARIOS)[:4]
    selected = [case for key in selected for case in
                ([name for name in SCENARIOS if name.startswith("wrapping-")] if key == "wrapping" else [key])]
    if any(key not in SCENARIOS for key in selected):
        raise ValueError("Select ooo, ip, ip-glazyrin, long (or omit for all)")

    for key in dict.fromkeys(selected):
        base_key = key.removeprefix("wrapping-")
        filename, marker, min_pages, total, tax, signer = SCENARIOS[key]
        filepath = ROOT / filename
        if not filepath.is_file():
            raise AssertionError(f"PDF not generated: {filepath}")
        reader = PdfReader(filepath, strict=True)
        if len(reader.pages) < min_pages:
            raise AssertionError(f"{filename}: expected at least {min_pages} page(s)")

        text = ""
        for i, page in enumerate(reader.pages, start=1):
            width, height = float(page.mediabox.width), float(page.mediabox.height)
            if abs(width - A4_WIDTH_PT) > 3 or abs(height - A4_HEIGHT_PT) > 3:
                raise AssertionError(
                    f"{filename}: page {i} not A4 ({width:.1f}x{height:.1f} pt)"
                )
            text += page.extract_text() or ""

        flat = re.sub(r"\s+", "", text)
        # Count actual printed titles, not just the single DOM <thead>.
        title = "Основныехарактеристикипредложенноготовара"
        if flat.count(title) != 1:
            raise AssertionError(f"{filename}: expected specification column titles exactly once")
        if base_key in ("ooo", "long", "conditions-ooo"):
            if re.sub(r"\s+", "", "+7 (981) 040-10-70") in flat:
                raise AssertionError(f"{filename}: removed mobile contact is still in PDF")
            if re.sub(r"\s+", "", "+7 (812) 983-44-33") not in flat:
                raise AssertionError(f"{filename}: city contact is missing in PDF")

        # Match only the NUMERIC 'ИТОГО: 24 000,00' from the actual table.
        # 'ИТОГО: 24 000 (прописью)' is a separate paragraph and must not qualify.
        table_totals = re.findall(r"ИТОГО:\s*(\d[\d\s\u00a0]*,\d{2})", text)
        if len(table_totals) != 1:
            raise AssertionError(
                f"{filename}: expected one numeric table total, got {table_totals!r}"
            )
        actual_total = re.sub(r"\s+", "", table_totals[0])
        if actual_total != total:
            raise AssertionError(
                f"{filename}: printed table total {actual_total!r}, expected {total!r}"
            )

        for expected in (marker, "TEST-DOCX" if key == "ooo" else "Q7", tax, signer, "Тестовыйзаказчик"):
            if expected not in flat:
                raise AssertionError(f"{filename}: missing printed value {expected!r}")

        if base_key in ("ip", "conditions-ip") and not re.search(
            r"Исх\.№Q7от«\d{2}»[а-яё]+\d{4}года", flat,
            flags=re.IGNORECASE
        ):
            raise AssertionError(f"{filename}: Zakharov outgoing number/date formatting incorrect")

        condition = "Тестоваяоплата30дней" if base_key in ("ooo", "long", "conditions-ooo") else "Тестовыйсрок14дней"
        if condition not in flat:
            raise AssertionError(f"{filename}: missing modified delivery/payment condition")

        check_equipment_rows(text, key, marker, filename)

        if key.startswith("wrapping-"):
            for term in ("Срок действия коммерческого предложения",
                         "Предложение действительно в течение тридцати календарных дней с даты его составления.",
                         "Продление срока согласовывается с заказчиком."):
                if re.sub(r"\s+", "", term) not in flat:
                    raise AssertionError(f"{filename}: clipped long condition {term!r}")

        if key in CUSTOM_TERMS:
            for term in CUSTOM_TERMS[key]:
                if re.sub(r"\s+", "", term) not in flat:
                    raise AssertionError(
                        f"{filename}: missing printed custom-condition text {term!r}"
                    )
            for forbidden in ("Удалённый пункт", "Этого текста не должно быть"):
                if re.sub(r"\s+", "", forbidden) in flat:
                    raise AssertionError(f"{filename}: removed custom condition printed")
            if key == "conditions-ip" and "Документы::" in flat:
                raise AssertionError(f"{filename}: double colon in printed condition")
            if key == "conditions-ip-glazyrin" and re.sub(
                r"\s+", "", "Сервисное обслуживание и поддержка"
            ) in flat:
                raise AssertionError(f"{filename}: removed standard condition printed")

        if key in MULTILINE_TERMS:
            before, after = MULTILINE_TERMS[key]
            # Requiring an extracted text-line boundary is stronger than the
            # existing compact text checks, though it is not a visual guarantee.
            pattern = re.escape(before) + r"[ \t]*\r?\n[ \t]*" + re.escape(after)
            if not re.search(pattern, text):
                raise AssertionError(
                    f"{filename}: explicit printed line break is missing "
                    f"between {before!r} and {after!r}"
                )

        print(f"OK {filename}: {len(reader.pages)} A4 pages, exact table total, equipment, client, condition, VAT and signer")

    print("PDF content checks passed; visual layout still requires inspecting the PDF.")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"PDF check failed: {error}", file=sys.stderr)
        sys.exit(1)
