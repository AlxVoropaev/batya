"""Parse local HTML as inert data. No browser, resource loading, or user profile."""
import json
import sys
from html.parser import HTMLParser

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
BLOCKED = {"script", "style", "iframe", "object", "embed", "template", "noscript"}
ATTRS = {"class", "data-date", "data-day", "data-id", "href", "hidden", "aria-hidden", "datetime"}


class SavedPage(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = {"nodeName": "#document", "childNodes": []}
        self.stack = [self.root]
        self.blocked = []
        self.count = 0

    def handle_starttag(self, tag, attributes):
        if self.blocked:
            if tag not in VOID:
                self.blocked.append(tag)
            return
        if tag in BLOCKED:
            if tag not in VOID:
                self.blocked.append(tag)
            return
        if tag in {"td", "th"} and self.stack[-1].get("tagName") in {"td", "th"}:
            self.stack.pop()
        if tag == "tr":
            while self.stack[-1].get("tagName") in {"td", "th", "tr"}:
                self.stack.pop()
        if len(self.stack) > 200 or self.count > 20000:
            raise ValueError("Page too complex")
        node = {"tagName": tag, "attrs": [{"name": k, "value": v or ""} for k, v in attributes if k in ATTRS], "childNodes": []}
        self.count += 1
        self.stack[-1]["childNodes"].append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attributes):
        self.handle_starttag(tag, attributes)
        if tag not in VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if self.blocked:
            if tag in self.blocked:
                self.blocked = self.blocked[:self.blocked.index(tag)]
            return
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].get("tagName") == tag:
                self.stack = self.stack[:i]
                return

    def handle_data(self, value):
        if not self.blocked and value:
            self.stack[-1]["childNodes"].append({"nodeName": "#text", "value": value})


try:
    raw = sys.stdin.buffer.read(2_000_001)
    if len(raw) > 2_000_000:
        raise ValueError("Page too large")
    parser = SavedPage()
    parser.feed(raw.decode("utf-8-sig"))
    parser.close()
    sys.stdout.write(json.dumps(parser.root, ensure_ascii=False))
except Exception:
    sys.stderr.write("Local HTML parsing failed\n")
    sys.exit(1)
