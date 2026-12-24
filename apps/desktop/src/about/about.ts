import type { AboutBridge, AboutState } from '../ipc.ts'

const { semestraAbout: app } = window as unknown as { semestraAbout: AboutBridge }

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const button = element<HTMLButtonElement>('button')

function show({ title, version, update, progress, action, changelog }: AboutState): void {
  document.title = title
  element('version').textContent = version
  element('update').textContent = update
  const bar = element<HTMLProgressElement>('progress')
  bar.hidden = progress === null
  bar.value = progress ?? 0
  button.hidden = progress !== null
  button.textContent = action.label
  button.disabled = !action.enabled
  button.classList.toggle('primary', action.primary)
  button.onclick = () => void app.call(action.call)
  element('changelog').hidden = changelog === null
  element('changelog').textContent = changelog
}

element('changelog').addEventListener('click', () => void app.call('changelog'))
app.onState(show)
void app.state().then(show)
