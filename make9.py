"""make9.py COMMIT RUN MAIN: the full run for #3312 (all tests, lint against MAIN, seven tries, the widths of the box)."""
import subprocess,sys
C,RUN,M=sys.argv[1:]; show=lambda r:subprocess.run(['git','show',r],capture_output=True,text=True,check=True).stdout
s=show('topic-6b:.github/workflows/proof.yml')
s=s.replace('35dff04f97490c9324bda2543dc8e0aeb62d141b',C).replace('proof/new-chat-topic-6',f'proof/{RUN}').replace('22c31fd8e7df76f9a8b7fdcfe41a1764f736a4d2',M)
s=''.join(l for l in s.splitlines(True) if 'again by' not in l).replace('on: "key"','on: "the link shows its key|no project yet"')
a="      - name: Try\n        if: always()\n"; assert s.count(a)==1
s=s.replace(a,"""      - name: The box at three widths
        if: always() && matrix.name == 'looks'
        working-directory: ade/web
        run: pnpm exec playwright test e2e/composer-width.spec.ts --browser=chromium --reporter=line --workers=1
"""+a); open('.github/workflows/proof.yml','w').write(s)
f='zz-new.spec.ts'; s=show('topic-8:'+f); a="toContainText(/What should we build in shop/i)"; assert s.count(a)==1
s=s.replace(a,"toContainText('What should we build in')").replace("      await expect(page.getByRole('option')).toHaveCount(0)\n      await picture('4b-here')","      await expect(headline(page)).toContainText('shop')\n      await expect(page.getByRole('option')).toHaveCount(0)\n      await picture('4b-here')")
open(f,'w').write(s)
W='/home/yannic/Desktop/Forks/iii-hq-workers'
fs=subprocess.run(['git','-C',W,'diff','--name-only','--diff-filter=d',M,C,'--','ade/web'],capture_output=True,text=True,check=True).stdout.split()
fs=[x[8:] for x in fs if x.endswith(('.ts','.tsx','.css'))]; open('topic-files.txt','w').write('\n'.join(fs)+'\n'); print(len(fs),'files,',s.count("4b-here"),'key step')
