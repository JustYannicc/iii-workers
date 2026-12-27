import { asks, Chat, offer, reply, says } from './base'

const ENGLISH = '## The plan\n\nRun `pnpm test`, see [the docs](https://acme.example) and `src/app.ts`.\n\n- one\n- two\n  1. first\n  2. second\n\n> A quote\n\n| File | Lines |\n| - | -: |\n| app.ts | 12 |\n\n```sh\npnpm test\n```'
offer({
  english: () => <Chat messages={[says('Clean up the scratch folder, please.'), reply(ENGLISH), asks()]} />,
  hebrew: () => <Chat messages={[says('נקה בבקשה את התיקייה `/tmp/scratch`'), reply('## התוכנית\n\nReact היא ספרייה, ואני מריץ `pnpm test` לפני המחיקה. ראו [the docs](https://acme.example).\n\n- פריט ראשון\n- פריט שני עם `src/app.ts`\n\n> ציטוט קצר\n\n| קובץ | שורות |\n| - | - |\n| app.ts | 12 |\n\nAn English paragraph stays on the left.'), asks()]} />,
  arabic: () => <Chat messages={[says('نظف المجلد من فضلك'), reply('سأحذف المجلد `/tmp/scratch` وأحتفظ بالملاحظات.\n\n1. أولاً\n2. ثانياً\n\n```sh\nrm -r /tmp/scratch\n```')]} />,
})
