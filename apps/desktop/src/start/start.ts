import { mountProgress } from '../../../web/src/desktop-start/progress.tsx'
import type { StartBridge, StartState } from '../ipc.ts'

const { semestraStart: app } = window as unknown as { semestraStart: StartBridge }

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

const showProgress = mountProgress(element('progress'), 'title')

function show({ title, hint, progress, failed, actions }: StartState): void {
  element('title').textContent = title
  element('hint').textContent = hint
  element('progress').hidden = failed
  showProgress(progress)
  element('actions').replaceChildren(
    ...actions.map(({ call, label }, index) => {
      const button = document.createElement('button')
      button.classList.toggle('primary', index === 0)
      button.textContent = label
      button.addEventListener('click', () => void app.call(call))
      return button
    }),
  )
}

app.onState(show)
void app.state().then(show)
