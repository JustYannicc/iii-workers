// A made-up function no permission file knows, so a call to it waits for the person.
import { registerWorker } from 'iii-sdk'
const iii = registerWorker(process.argv[2], { workerName: 'harbor' })
iii.registerFunction('harbor::paint', async () => ({ painted: true }), { description: 'Paint a boat' })
console.log('up')
