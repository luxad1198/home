"""Check real downloaded DOCX files using only Python's standard library.

From repo root: python3 scripts/check-word-documents.py [ooo|ip|ip-glazyrin|long]
DOCX structure checks are not a substitute for rendering it in an office editor.
"""
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path("artifacts/word-docx")
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
SCENARIOS = {
    "ooo": ("rtstandard.docx", "RTPDF01", "Марков Д.Е.", "НДС22%", "Тестоваяоплата30дней", 3),
    "ip": ("zakharov.docx", "ZKPDF02", "Захаров М.С.", "НДС5%", "Тестовыйсрок14дней", 3),
    "ip-glazyrin": ("glazyrin.docx", "GLPDF03", "Глазырин А.А.", "НДСнеоблагается", "Тестовыйсрок14дней", 3),
    "long": ("rtstandard-multipage.docx", "RTPDF04", "Марков Д.Е.", "НДС22%", "Тестоваяоплата30дней", 21),
    "conditions-ooo": ("rtstandard-conditions.docx", "RTCOND05", "Марков Д.Е.", "НДС22%", "Тестоваяоплата30дней", 3),
    "conditions-ip": ("zakharov-conditions.docx", "ZKCOND06", "Захаров М.С.", "НДС5%", "Тестовыйсрок14дней", 3),
    "conditions-ip-glazyrin": ("glazyrin-conditions.docx", "GLCOND07", "Глазырин А.А.", "НДСнеоблагается", "Тестовыйсрок14дней", 3),
}


# Unique anchors from real user-edited extra conditions.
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


# Explicit user-entered newlines in one custom condition, not just two
# fragments that might appear anywhere in the Word document.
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


def has_explicit_break(document, before, after):
    for paragraph in document.iter(W + "p"):
        lines = [""]
        for part in paragraph.iter():
            if part.tag in (W + "br", W + "cr"):
                lines.append("")
            elif part.tag == W + "t":
                lines[-1] += part.text or ""
        if any(
            compact(before) in compact(line) and
            compact(after) in compact("".join(lines[index + 1:]))
            for index, line in enumerate(lines[:-1])
        ):
            return True
    return False


def compact(s):
    return re.sub(r"\s+", "", s or "")


def text_content(element):
    return "".join(part.text or "" for part in element.iter(W + "t"))


def read_document(path):
    if not path.is_file():
        raise AssertionError(f"Word export not found: {path}")
    if not zipfile.is_zipfile(path):
        raise AssertionError(f"{path.name} is not a valid ZIP/DOCX")

    with zipfile.ZipFile(path) as archive:
        bad = archive.testzip()
        if bad:
            raise AssertionError(f"{path.name}: corrupt ZIP member {bad}")
        required = {"word/document.xml", "[Content_Types].xml"}
        if not required.issubset(archive.namelist()):
            raise AssertionError(f"{path.name}: missing core OOXML entries")
        document = ET.fromstring(archive.read("word/document.xml"))
        footers = [
            ET.fromstring(archive.read(name))
            for name in archive.namelist()
            if re.fullmatch(r"word/footer\d+\.xml", name)
        ]
    return document, footers


def check(key):
    filename, marker, signer, tax, condition, expected_rows = SCENARIOS[key]
    document, footers = read_document(ROOT / filename)
    doc_text = compact(text_content(document))

    if key in ("ooo", "long", "conditions-ooo"):
        # The removed mobile must not appear in the ООО document footer/contact block.
        assert compact("+7 (981) 040-10-70") not in doc_text, (
            f"{filename}: removed mobile contact still appears in Word"
        )
        assert compact("+7 (812) 983-44-33") in doc_text, (
            f"{filename}: remaining city contact was lost from Word"
        )

    expected_total = "42000,00" if key == "long" else "24000,00"
    for term in (marker, "Тестовыйзаказчик", "TEST-DOCX" if key == "ooo" else "Q7", signer, tax, condition, expected_total):
        if compact(term) not in doc_text:
            raise AssertionError(f"{filename}: missing printed text {term!r}")

    if key in CUSTOM_TERMS:
        for term in CUSTOM_TERMS[key]:
            if compact(term) not in doc_text:
                raise AssertionError(f"{filename}: missing custom-condition content {term!r}")
        for forbidden in ("Удалённый пункт", "Этого текста не должно быть"):
            if compact(forbidden) in doc_text:
                raise AssertionError(f"{filename}: deleted condition was exported")
        if key == "conditions-ip" and "Документы::" in doc_text:
            raise AssertionError(f"{filename}: duplicated colon in Zakharov condition")
        if key == "conditions-ip-glazyrin" and compact(
            "Сервисное обслуживание и поддержка"
        ) in doc_text:
            raise AssertionError(f"{filename}: deleted standard condition was exported")

    if key in MULTILINE_TERMS:
        before, after = MULTILINE_TERMS[key]
        if not has_explicit_break(document, before, after):
            raise AssertionError(
                f"{filename}: custom condition lost the explicit Word line break "
                f"between {before!r} and {after!r}"
            )

    # The Zakharov standard delivery term is an inline contenteditable;
    # preserve its manual Enter across input storage and Word export.
    if key == "ip" and not has_explicit_break(
        document, "Тестовый срок 14 дней", "Дополнительная строка условия"
    ):
        raise AssertionError(f"{filename}: Zakharov delivery term lost the manual Word line break")

    # ООО: the first customer name must follow "Заказчику:" on the SAME line.
    # Check explicit OOXML breaks, not just total text (which hides line breaks).
    if key in ("ooo", "long", "conditions-ooo"):
        paragraphs = [
            paragraph for paragraph in document.iter(W + "p")
            if "Заказчику:" in text_content(paragraph)
        ]
        if len(paragraphs) != 1:
            raise AssertionError(f"{filename}: expected one customer paragraph")
        first_line = ""
        for node in paragraphs[0].iter():
            if node.tag in (W + "br", W + "cr"):
                break
            if node.tag == W + "t":
                first_line += node.text or ""
        if "Заказчику:Тестовыйзаказчик" not in compact(first_line):
            raise AssertionError(f"{filename}: customer moved below caption in DOCX")

    # Verify the actual specification: seven physical columns and enough table rows.
    spec_tables = [
        table for table in document.iter(W + "tbl")
        if len(table.findall("./" + W + "tblGrid/" + W + "gridCol")) == 7
    ]
    if len(spec_tables) != 1:
        raise AssertionError(f"{filename}: expected exactly one seven-column specification")
    spec_rows = spec_tables[0].findall("./" + W + "tr")
    # Continuation pages must not repeat column titles, including a total-only page.
    for row in spec_rows:
        repeat = row.find("./" + W + "trPr/" + W + "tblHeader")
        if repeat is not None and repeat.get(W + "val", "true") not in ("0", "false", "off"):
            raise AssertionError(f"{filename}: specification header repeats on continuation pages")
    if len(spec_rows) != expected_rows:
        raise AssertionError(
            f"{filename}: expected exactly {expected_rows} specification rows, got {len(spec_rows)}"
        )

    # Check data rows, not an incidental occurrence in a header, description or footer.
    # Long fixture: 1 base row + 18 additional products + header + total = 21 rows.
    equipment_rows = spec_rows[1:-1]
    if len(equipment_rows) != expected_rows - 2:
        raise AssertionError(f"{filename}: equipment row count mismatch")
    for index, row in enumerate(equipment_rows):
        cells = row.findall("./" + W + "tc")
        if len(cells) != 7:
            raise AssertionError(f"{filename}: equipment row {index + 1} lost a cell")
        name = compact(text_content(cells[1]))
        expected_name = (
            compact(marker + " Тестовое оборудование") if index == 0
            else compact(f"Дополнительное оборудование {index}")
        )
        if name != expected_name:
            raise AssertionError(
                f"{filename}: equipment row {index + 1} is {name!r}, expected {expected_name!r}"
            )

        # Match all seven cells in this SAME equipment row. A valid grand
        # total must not hide a damaged quantity, unit price or description.
        first = index == 0
        expected = (
            str(index + 1),
            expected_name,
            compact("Процессор и память\nВторая строка с дополнительными характеристиками")
            if first else compact(
                "Описание технических параметров, комплектации и гарантийных условий. " * 3
            ),
            "Китай" if first else "Россия",
            "2" if first else "1",
            "12000,00" if first else "1000,00",
            "24000,00" if first else "1000,00",
        )
        for col_index, (cell, expected_value) in enumerate(zip(cells, expected)):
            actual = compact(text_content(cell))
            if actual != expected_value:
                raise AssertionError(
                    f"{filename}: equipment row {index + 1}, column {col_index + 1}: "
                    f"{actual!r} != {expected_value!r}"
                )

    # The classic forms have a one-line visual gap after the title.
    if key in ("ooo", "ip", "long", "conditions-ooo", "conditions-ip"):
        titles = [
            paragraph for paragraph in document.iter(W + "p")
            if text_content(paragraph).strip() == "КОММЕРЧЕСКОЕ ПРЕДЛОЖЕНИЕ"
        ]
        if len(titles) != 1:
            raise AssertionError(f"{filename}: expected exactly one proposal title")
        spacing = titles[0].find("./" + W + "pPr/" + W + "spacing")
        if spacing is None or spacing.get(W + "after") != "340":
            raise AssertionError(f"{filename}: title-to-intro spacing incorrect")

    # Verify the actual monetary cells' paragraph alignment, not just text.
    monetary_align = (
        "center" if key in ("ip", "conditions-ip") else "right"
    )
    for row in equipment_rows:
        cells = row.findall("./" + W + "tc")
        for col_index in (5, 6):
            paragraph = cells[col_index].find("./" + W + "p")
            justify = paragraph.find("./" + W + "pPr/" + W + "jc")
            if justify is None or justify.get(W + "val") != monetary_align:
                raise AssertionError(
                    f"{filename}: column {col_index + 1} not {monetary_align} aligned"
                )

    if key in ("ip", "conditions-ip"):
        rows_with_number = [
            text_content(p) for p in document.iter(W + "p")
            if "Исх. № Q7" in text_content(p)
        ]
        if len(rows_with_number) != 1 or not re.search(
            r"Исх\. № Q7 от «\d{2}» [а-яё]+ \d{4} года",
            rows_with_number[0],
            flags=re.IGNORECASE
        ):
            raise AssertionError(f"{filename}: outgoing date/number format incorrect")

    # The sum must be in the last cell of the actual total row.
    # Merely finding '24 000,00' anywhere also matches the first equipment position.
    total_cells = spec_rows[-1].findall("./" + W + "tc")
    if len(total_cells) != 2 or compact(text_content(total_cells[0])).upper() != "ИТОГО:":
        raise AssertionError(f"{filename}: malformed total row")
    grand_paragraph = total_cells[1].find("./" + W + "p")
    grand_justify = grand_paragraph.find("./" + W + "pPr/" + W + "jc")
    if grand_justify is None or grand_justify.get(W + "val") != monetary_align:
        raise AssertionError(f"{filename}: grand total not {monetary_align} aligned")
    actual_total = compact(text_content(total_cells[1]))
    if actual_total != expected_total:
        raise AssertionError(
            f"{filename}: table total is {actual_total!r}, expected {expected_total!r}"
        )

    # Word stores page dimensions/margins in twips. A4 = approximately 11906 x 16838 twips.
    page_size = document.find(".//" + W + "sectPr/" + W + "pgSz")
    margins = document.find(".//" + W + "sectPr/" + W + "pgMar")
    if page_size is None or margins is None:
        raise AssertionError(f"{filename}: missing page size or margins")
    get = lambda element, attr: int(element.get(W + attr, "0"))
    if abs(get(page_size, "w") - 11906) > 3 or abs(get(page_size, "h") - 16838) > 3:
        raise AssertionError(f"{filename}: page is not A4")
    expected_margins = (
        {"top": 680, "bottom": 850, "left": 794, "right": 794}
        if key in ("ip-glazyrin", "conditions-ip-glazyrin")
        else {"top": 720, "bottom": 720, "left": 850, "right": 850}
    )
    for name, expected in expected_margins.items():
        if get(margins, name) != expected:
            raise AssertionError(f"{filename}: incorrect {name} margin")

    if not footers or not any("Страница" in text_content(f) for f in footers):
        raise AssertionError(f"{filename}: missing page-number footer")
    if "Втораястрокасдополнительнымихарактеристиками" not in doc_text:
        raise AssertionError(f"{filename}: multiline equipment description lost")
    print(f"OK {filename}: DOCX XML, A4, margins, {len(spec_rows)} exact rows, total cell, all products and signer")


def main():
    selected = sys.argv[1:] or list(SCENARIOS)[:4]
    for key in selected:
        if key not in SCENARIOS:
            raise ValueError("Unknown scenario: " + key)
    for key in dict.fromkeys(selected):
        check(key)
    print("DOCX structure verified. Open or render files for visual pagination checks.")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Word export check failed: {exc}", file=sys.stderr)
        sys.exit(1)
