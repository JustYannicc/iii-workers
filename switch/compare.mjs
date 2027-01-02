import {readFileSync} from 'node:fs'
const results=process.argv.slice(2).map(path=>JSON.parse(readFileSync(path,'utf8')))
if(!results.length) throw Error('Usage: node compare.mjs result.json ...')
const width=Math.max(15,...results.map(r=>r.version.length+2))
const row=(name,cells)=>console.log(name.padEnd(29)+cells.map(c=>String(c).padStart(width)).join(''))
row('median ms',results.map(r=>r.version))
for(const label of new Set(results.flatMap(r=>r.runs.map(run=>run.label)))) {
  console.log('\n'+label)
  const columns=results.map(r=>r.runs.find(x=>x.label===label)?.summary)
  for(const field of ['shown','quiet']) row(field,columns.map(c=>c?.[field].toFixed(1)??'—'))
  for(const part of Object.keys(columns.find(Boolean).parts))
    row(part,columns.map(c=>c?.parts[part]?.self.toFixed(1)??'—'))
}
