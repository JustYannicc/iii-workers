import { FileIcon } from '@iii-workers/icons'
import { MarqueeLabel } from '../src/components/sidebar/MarqueeLabel'
import { PaneTabStrip } from '../src/components/workspace/PaneTabStrip'
import { asks, Chat, offer, reply, says } from './base'

const ENGLISH = '## The plan\n\nRun `pnpm test`, see [the docs](https://acme.example) and `src/app.ts`.\n\n- one\n- two\n  1. first\n  2. second\n\n> A quote\n\n| File | Lines |\n| - | -: |\n| app.ts | 12 |\n\n```sh\npnpm test\n```'
const nothing = () => {}

/** Titles as narrow tabs and as rows of a narrow list: one that fits, one that doesn't. */
function Titles({ titles }: { titles: string[] }) {
  return (
    <div className="flex w-80 flex-col gap-6 bg-background p-4">
      <PaneTabStrip
        tabs={titles.map((label, index) => ({ id: `t${index}`, label, icon: FileIcon }))}
        activeId="t0"
        onActivate={nothing}
        onClose={nothing}
        onMove={nothing}
      />
      <div className="flex w-48 flex-col gap-2 text-sm">
        {titles.map((title) => (
          <div key={title} className="flex min-w-0">
            <MarqueeLabel className="iii-ui-tree-item__label">{title}</MarqueeLabel>
          </div>
        ))}
      </div>
    </div>
  )
}

offer({
  english: () => <Chat messages={[says('Clean up the scratch folder, please.'), reply(ENGLISH), asks()]} />,
  // Titles, bare paths and a held picture from the left: nothing may move.
  'english-titles': () => <Titles titles={['Sidebar', 'Fix ./src/a.ts and the React Router in the sidebar']} />,
  'english-marks': () => <Chat messages={[says('Open ./src/a.ts, please.'), reply('Edit /etc/hosts and src/components/, then run it with --force.\n\n![A chart](https://acme.example/chart.png)')]} />,
  hebrew: () => <Chat messages={[says('נקה בבקשה את התיקייה `/tmp/scratch`'), reply('## התוכנית\n\nReact היא ספרייה, ואני מריץ `pnpm test` לפני המחיקה. ראו [the docs](https://acme.example).\n\n- פריט ראשון\n- פריט שני עם `src/app.ts`\n\n> ציטוט קצר\n\n| קובץ | שורות |\n| - | - |\n| app.ts | 12 |\n\nAn English paragraph stays on the left.'), asks()]} />,
  arabic: () => <Chat messages={[says('نظف المجلد من فضلك'), reply('سأحذف المجلد `/tmp/scratch` وأحتفظ بالملاحظات.\n\n1. أولاً\n2. ثانياً\n\n```sh\nrm -r /tmp/scratch\n```')]} />,
  // The second title must show its beginning (תיקון) at the right and fade at the left.
  'hebrew-titles': () => <Titles titles={['תיקון קצר', 'תיקון React Router בסרגל הצד של הקונסולה', 'הוסף --force אל ./src/a.ts']} />,
  // Marks stay at their word: ./src/a.ts, /etc/hosts, src/components/, --force, .env, C++. The button keeps off its chip.
  'hebrew-marks': () => <Chat messages={[says('פתח את ./src/a.ts בבקשה'), reply('פתח את ./src/a.ts ואז ערוך את /etc/hosts, וגם את src/components/ ואת .env. אחר כך הרץ את זה עם --force.\n\n- הקובץ ./src/b.ts\n- קוד ב C++\n\n![תרשים](https://acme.example/chart.png)')]} />,
  // Half written, a backtick still open: from the right, and the caret keeps off the last word.
  'hebrew-writing': () => <Chat messages={[says('הרץ את הבדיקות'), { ...reply('הרץ את `pnpm install and then pnpm test it all again'), streaming: true }]} />,
})
