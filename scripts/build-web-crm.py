"""Package the mobile CRM with the same data services used by the extension."""
from pathlib import Path
import hashlib
import shutil
import re
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
source = root / "web-crm"
output = root / "build" / "web-crm"
output.mkdir(parents=True, exist_ok=True)
services = ["overview", "company", "invitations", "notes", "campaigns", "deals", "reminders", "prompts"]
scripts = [
    root / "src/shared/utils.js", root / "src/shared/whatsapp-composer.js", source / "transport.js", source / "lusha-web.js",
    root / "src/background/lusha-service.js",
    *(root / "src/background" / f"supabase-{service}.js" for service in services),
    root / "src/popup/list/grid.js", root / "src/prompts.js", source / "detail-bridge.js",
    source / "configuration.js", source / "app.js",
]
(output / "crm.js").write_text("\n;\n".join(path.read_text(encoding="utf-8") for path in scripts), encoding="utf-8")
icon_files = {"crm.webmanifest", *(f"crm-icon-{size}.png" for size in (32, 180, 192, 512))}
for name in ["index.html", "api.php", "lusha-storage.php", "crm.css", *icon_files]:
    shutil.copyfile(source / name, output / name)


# Ship the actual extension detail and To Do screens as an isolated document.
popup = root / "src/popup"
frame = (popup / "sidepanel.html").read_text(encoding="utf-8")
frame = frame.replace("<html>", '<html data-profile-source="crm-record">', 1)
script_tags = re.compile(r'<script src="([^"]+)"></script>')
frame_files = [(popup / path).resolve() for path in script_tags.findall(frame)]
frame_scripts = [source / "frame-environment.js", *frame_files, source / "frame-start.js"]
(output / "detail.js").write_text("\n;\n".join(p.read_text(encoding="utf-8") for p in frame_scripts), encoding="utf-8")
frame = script_tags.sub("",frame).replace("</body>",'<script src="detail.js"></script></body>')
frame = frame.replace('<link rel="stylesheet" href="popup.css" />', """<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'">
<link rel="stylesheet" href="detail.css">""")
(output / "detail.html").write_text(frame,encoding="utf-8")
styles = (popup / "popup.css").read_text(encoding="utf-8")
styles = re.sub(r'@import url\("([^"]+)"\);',lambda m:(popup / m[1]).read_text(encoding="utf-8"),styles)
(output / "detail.css").write_text(styles + (source / "frame.css").read_text(encoding="utf-8"),encoding="utf-8")

# Hostinger caches scripts and styles for a week. Publish children first and
# point each parent at the exact bytes it was built and tested with.
def fingerprint(name):
    path = output / name
    digest = hashlib.sha256(path.read_bytes()).hexdigest()[:16]
    versioned = path.with_name(f"{path.stem}.{digest}{path.suffix}")
    shutil.copyfile(path, versioned)
    return versioned.name

def update_links(name, children):
    path = output / name
    content = path.read_text(encoding="utf-8")
    for child in children:
        assert child in content
        content = content.replace(child, fingerprint(child))
    path.write_text(content, encoding="utf-8")

shared_styles = [(source / name).read_text(encoding="utf-8") for name in ["mobile-fields.css", "record-actions.css"]]
with (output / "crm.css").open("a", encoding="utf-8") as css:
    css.write((root / "src/shared/whatsapp-composer.css").read_text(encoding="utf-8"))
for name in ["crm.css", "detail.css"]:
    with (output / name).open("a", encoding="utf-8") as css:
        for stylesheet in shared_styles:
            css.write("\n" + stylesheet)

update_links("detail.html", ["detail.js", "detail.css"])
update_links("crm.js", ["detail.html"])
update_links("index.html", ["crm.js", "crm.css"])

# Open tabs keep their versioned JS and can request its detail frame after a deploy.
# Hostinger replaces the site when extracting an archive, so include earlier assets.
release = root / "dist" / "web-crm.zip"
release.parent.mkdir(exist_ok=True)
entry_files = {"index.html", "api.php", "lusha-storage.php", "crm.js", "crm.css", "detail.html", "detail.js", "detail.css"}
with ZipFile(release, "w", ZIP_DEFLATED) as archive:
    for path in sorted(output.iterdir()):
        if path.name in entry_files or path.name in icon_files or re.fullmatch(r"(crm|detail)\.[0-9a-f]{16}\.(js|css|html)", path.name):
            archive.write(path, path.name)
