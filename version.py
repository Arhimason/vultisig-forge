"""The Forge counter starts at 1 again for each upstream release."""
import re

REVISION = 17


def versions(pin):
    tag = pin["tag"]
    if not re.fullmatch(r"v(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", tag):
        raise ValueError("Invalid upstream version")
    chrome = f"{tag[1:]}.{REVISION}"
    if REVISION < 1 or max(map(int, chrome.split("."))) > 65535:
        raise ValueError("Version outside Chrome range")
    return f"{tag}-forge.{REVISION}", chrome
