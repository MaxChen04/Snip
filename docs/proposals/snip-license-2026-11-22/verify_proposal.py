from pathlib import Path
import subprocess,tempfile,hashlib
root=Path(__file__).resolve().parents[3]; patch=Path(__file__).with_name('proposed-license.patch')
paths=['LICENSE','NOTICE','README.md','CONTRIBUTING.md','THIRD_PARTY_NOTICES.md','web/src/components/landing-page.tsx']
base='52b4d5a750a71ee0526cf4d1bb3e2da308eb2cc7'
original={p:(root/p).read_bytes() for p in paths}
for p in paths: assert original[p]==subprocess.check_output(['git','show',f'{base}:{p}'],cwd=root)
with tempfile.TemporaryDirectory(prefix='snip-license-check-') as tmp:
 t=Path(tmp)
 subprocess.run(['git','init','-q',tmp],check=True)
 for p,b in original.items(): (t/p).parent.mkdir(parents=True,exist_ok=True); (t/p).write_bytes(b)
 subprocess.run(['git','apply','--check',str(patch)],cwd=t,check=True)
 subprocess.run(['git','apply',str(patch)],cwd=t,check=True)
 marker=b'-------------------------------------------------------------------------------'
 assert original['LICENSE'].split(marker,1)[1]==(t/'LICENSE').read_bytes().split(marker,1)[1]
 section=b'## Example screenshots'
 assert original['THIRD_PARTY_NOTICES.md'].split(section,1)[1]==(t/'THIRD_PARTY_NOTICES.md').read_bytes().split(section,1)[1]
 assert 'Commons Clause' not in (t/'NOTICE').read_text()
 assert 'Commons Clause' not in (t/'CONTRIBUTING.md').read_text()
 assert 'Commons Clause' not in (t/'THIRD_PARTY_NOTICES.md').read_text()
 assert 'Commons Clause' not in (t/'web/src/components/landing-page.tsx').read_text()
 assert 'ordinary setup or support of a free, self-hosted copy' in (t/'LICENSE').read_text()
 second=subprocess.run(['git','apply','--check',str(patch)],cwd=t,capture_output=True)
 assert second.returncode!=0,'Reapplication must fail rather than silently duplicate terms'
 subprocess.run(['git','apply','--reverse','--check',str(patch)],cwd=t,check=True)
 subprocess.run(['git','apply','--reverse',str(patch)],cwd=t,check=True)
 for p,b in original.items(): assert (t/p).read_bytes()==b
for p,b in original.items(): assert (root/p).read_bytes()==b
print('PASS: dry-run/apply; unchanged Apache body; unchanged all third-party entries; consistent labels; repeated apply rejected; reverse restores all six files; operative files unchanged.')
print('Apache body SHA256:',hashlib.sha256(original['LICENSE'].split(b'-------------------------------------------------------------------------------',1)[1]).hexdigest())
print('Third-party entries SHA256:',hashlib.sha256(original['THIRD_PARTY_NOTICES.md'].split(b'## Example screenshots',1)[1]).hexdigest())
