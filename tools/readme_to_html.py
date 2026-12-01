"""Copy the README's method, accuracy and data sections into index.html (the #method block)."""
import html, os, re
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
md = open(os.path.join(ROOT, "README.md"), encoding="utf-8").read()
md = md[md.index("## The two scenarios"):]

def inline(t):
    t = html.escape(t, quote=False)
    t = re.sub(r"\[([^\]]+)\]\((https?://[^)]+)\)", r"<a href='\2' target='_blank' rel='noopener'>\1</a>", t)
    t = re.sub(r"(?<![\'>])(https?://[^\s<]+)", r"<a href='\1' target='_blank' rel='noopener'>\1</a>", t)
    t = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", t)
    t = re.sub(r"`([^`]+)`", r"<code>\1</code>", t)
    return t

lines, out, i = md.split("\n"), [], 0
def block_list(ordered):
    global i
    items = []
    pat = r"\d+\. " if ordered else r"- "
    while i < len(lines):
        l = lines[i]
        if re.match(pat, l):
            items.append({"text": [re.sub("^" + pat, "", l)], "subs": [], "after": []}); i += 1
        elif l.startswith("  ") and items:
            s = l.strip()
            if s.startswith("- "): items[-1]["subs"].append(s[2:])
            elif s: (items[-1]["after"] if items[-1]["subs"] else items[-1]["text"]).append(s)
            i += 1
        elif l.strip() == "" and i + 1 < len(lines) and (lines[i + 1].startswith("  ") or re.match(pat, lines[i + 1])):
            i += 1
        else:
            break
    tag = "ol" if ordered else "ul"
    def item(it):
        h = "<li>" + "<br>".join(inline(x) for x in it["text"])
        if it["subs"]: h += "<ul>" + "".join("<li>" + inline(x) + "</li>" for x in it["subs"]) + "</ul>"
        if it["after"]: h += "<p>" + " ".join(inline(x) for x in it["after"]) + "</p>"
        return h + "</li>"
    out.append("<%s class='method'>%s</%s>" % (tag, "".join(item(x) for x in items), tag))

while i < len(lines):
    l = lines[i]
    if l.startswith("### "): out.append("<h4 class='mh4'>" + inline(l[4:]) + "</h4>"); i += 1
    elif l.startswith("## "): out.append("<h3 class='mh'>" + inline(l[3:]) + "</h3>"); i += 1
    elif l.startswith("|"):
        rows = []
        while i < len(lines) and lines[i].startswith("|"):
            rows.append([c.strip() for c in lines[i].strip("|").split("|")]); i += 1
        out.append("<div class='tablewrap'><table class='dt'><thead><tr>" + "".join("<th>" + inline(c) + "</th>" for c in rows[0]) + "</tr></thead><tbody>" +
                   "".join("<tr>" + "".join("<td>" + inline(c) + "</td>" for c in r) + "</tr>" for r in rows[2:]) + "</tbody></table></div>")
    elif re.match(r"\d+\. ", l): block_list(True)
    elif l.startswith("- "): block_list(False)
    elif l.strip(): out.append("<p>" + inline(l) + "</p>"); i += 1
    else: i += 1

p = os.path.join(ROOT, "index.html")
s = open(p, encoding="utf-8").read()
s = re.sub(r'(<div class="method-body" id="method">).*?(</div>\n      </section>)', lambda m: m.group(1) + "\n" + "\n".join(out) + "\n        " + m.group(2), s, flags=re.S)
open(p, "w", encoding="utf-8").write(s)
print("ok", len(out))
