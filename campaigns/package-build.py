"""Package deployable source with only the required runtime files."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import json

service = Path(__file__).resolve().parent
repo = service.parent
out = repo / "dist" / "campaigns"
out.mkdir(parents=True, exist_ok=True)
with ZipFile(out / "lef-campaigns-hostinger.zip", "w", ZIP_DEFLATED) as archive:
    for file in sorted(service.glob("*.js")):
        archive.write(file, "campaigns/" + file.name)
    for file in sorted((service / "public").iterdir()):
        archive.write(file, "campaigns/public/" + file.name)
    source = repo / "supabase/functions/lef-crm-mcp/email.mjs"
    archive.write(source, source.relative_to(repo).as_posix())
    package = json.loads((service / "package.json").read_text())
    package["scripts"] = {"build": "node --check campaigns/server.js && node --check campaigns/journey.js", "start": "node server.js", "tick": "node campaigns/tick.js", "connect-mail": "node campaigns/connect-mail.js"}
    archive.writestr("package.json", json.dumps(package, indent=2))
    archive.write(service / "package-lock.json", "package-lock.json")
    archive.writestr("server.js", "import './campaigns/server.js';\n")
with ZipFile(out / "lef-whatsapp-linux.zip", "w", ZIP_DEFLATED) as archive:
    for name in ["bridge.js", "package.json", "package-lock.json", "lef-whatsapp.service", "lef-whatsapp-personal.service"]:
        archive.write(service / "linux" / name, name)
with ZipFile(out / "lef-linkedin-linux.zip", "w", ZIP_DEFLATED) as archive:
    for name in ["linkedin_dm.py", "linkedin_refresh.py", "linkedin_recovery.py", "lef-linkedin-recovery.service",
                 "lef-linkedin-dm.service", "lef-linkedin-dm.timer",
                 "lef-profile-refresh.service", "lef-profile-refresh.timer", "lef-profile-signin.service"]:
        archive.write(service / "linux" / name, name)
    archive.write(repo / "src/content/linkedin-recipient.js", "linkedin-recipient.js")
print(out)
