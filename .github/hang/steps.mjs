// Writes each step as it begins and ends, to see where a run stands.
import { appendFileSync } from 'node:fs'
const say = (text) => appendFileSync(process.env.HANG_STEPS, `${new Date().toISOString()} ${text}\n`)
export default class {
  onStepBegin(_t, _r, s) { say(`> [${s.category}] ${s.title} ${s.location?.line ?? ''}`) }
  onStepEnd(_t, _r, s) { say(`< [${s.category}] ${s.title} ${s.location?.line ?? ''} ${s.duration}ms ${s.error?.message?.slice(0, 200) ?? ''}`) }
  onStdOut(chunk) { process.stdout.write(chunk) }
  onTestEnd(_t, r) { say(`END ${r.status} ${r.errors.map((e) => e.message).join('\n').slice(0, 1500)}`) }
}
