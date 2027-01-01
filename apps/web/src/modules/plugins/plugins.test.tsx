import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Suspense } from 'react'
import { expect, test } from 'vitest'
import { ModuleRegistry } from '@/app/registry'
import { prefetchUiPrefs, readUiPref } from '@/app/ui-pref'
import template from '@/modules/_template/manifest'
import { API, renderWithRouter, server } from '@/test-utils'
import PluginCatalog from './PluginCatalog'
import plugins from './manifest'

function entry(id: string, kind: 'plugin' | 'core', installed: boolean, summary = '') {
  return {
    id,
    kind,
    name_key: `${id}_name`,
    description_key: `${id}_description`,
    summary,
    version: '1.0.0',
    author: 'Semestra',
    default_installed: false,
    installed,
    installed_at: null,
    provides: { pages: [], cards: [], capabilities: [] },
  }
}

/** A catalog whose installed state follows the install and uninstall calls it receives. */
function catalog(initial: Record<string, boolean>, { failUninstall = false } = {}) {
  const installed = { ...initial }
  const calls: string[] = []
  server.use(
    http.get(`${API}/plugins/catalog`, () =>
      HttpResponse.json({
        items: [
          entry('plugins', 'core', true),
          entry('template', 'plugin', installed.template ?? false),
          entry('abacus', 'plugin', installed.abacus ?? false, 'Counts beads'),
        ],
      }),
    ),
    http.put(`${API}/plugins/:id/installation`, ({ params }) => {
      const id = String(params.id)
      installed[id] = true
      calls.push(`install ${id}`)
      return HttpResponse.json(entry(id, 'plugin', true))
    }),
    http.delete(`${API}/plugins/:id/installation`, ({ params, request }) => {
      const id = String(params.id)
      if (failUninstall) {
        calls.push(`uninstall ${id} failed`)
        return HttpResponse.json(
          { error: { code: 'internal', params: {}, request_id: 'r1' } },
          { status: 500 },
        )
      }
      installed[id] = false
      calls.push(`uninstall ${id} purge=${new URL(request.url).searchParams.get('purge_data')}`)
      return HttpResponse.json(entry(id, 'plugin', false))
    }),
  )
  return calls
}

function renderCatalog() {
  return renderWithRouter(
    <ModuleRegistry value={[plugins, template]}>
      <Suspense>
        <PluginCatalog />
      </Suspense>
    </ModuleRegistry>,
  )
}

test('the marketplace groups plugins by whether they are installed and searches them', async () => {
  catalog({ abacus: true })
  renderCatalog()
  const installed = within(await screen.findByRole('region', { name: 'Installed' }))
  expect(installed.getByText('Counts beads')).toBeInTheDocument()
  expect(installed.getByRole('button', { name: 'More actions for abacus' })).toBeInTheDocument()
  const available = within(screen.getByRole('region', { name: 'Not installed' }))
  expect(available.getByRole('button', { name: 'Install' })).toBeInTheDocument()

  const user = userEvent.setup()
  await user.type(screen.getByRole('searchbox', { name: 'Search plugins' }), 'zzz')
  expect(screen.getByText('No matching plugins')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(screen.getByText('Module template')).toBeInTheDocument()
  expect(screen.getByRole('searchbox', { name: 'Search plugins' })).toHaveValue('')

  await user.type(screen.getByRole('searchbox', { name: 'Search plugins' }), 'beads')
  expect(screen.queryByText('Module template')).not.toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Not installed' })).not.toBeInTheDocument()
  expect(screen.getByText('abacus')).toBeInTheDocument()
})

test('installing and uninstalling move a plugin between the groups', async () => {
  catalog({ abacus: true })
  renderCatalog()
  const user = userEvent.setup()
  const available = await screen.findByRole('region', { name: 'Not installed' })
  await user.click(within(available).getByRole('button', { name: 'Install' }))
  // The last plugin left "Not installed": the group goes, and the plugin is under "Installed".
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: 'Not installed' })).not.toBeInTheDocument(),
  )
  const installed = within(screen.getByRole('region', { name: 'Installed' }))
  expect(installed.getByText('Module template')).toBeInTheDocument()
  expect(installed.getByText('abacus')).toBeInTheDocument()

  await user.click(installed.getByRole('button', { name: 'More actions for abacus' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Uninstall' }))
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Uninstall' }),
  )
  const back = within(await screen.findByRole('region', { name: 'Not installed' }))
  expect(back.getByText('abacus')).toBeInTheDocument()
  expect(
    within(screen.getByRole('region', { name: 'Installed' })).queryByText('abacus'),
  ).not.toBeInTheDocument()
})

test('an install shows with its answer, while the catalog refetch it starts is still out', async () => {
  // M00 §4.7: the catalog reads once; every read after the install never answers. The plugin
  // must still move to "Installed", so its button cannot be clicked to install it again.
  const calls = catalog({ abacus: true })
  let reads = 0
  server.use(
    http.get(`${API}/plugins/catalog`, async () => {
      reads += 1
      if (reads > 1) await new Promise(() => {})
      return HttpResponse.json({
        items: [
          entry('plugins', 'core', true),
          entry('template', 'plugin', false),
          entry('abacus', 'plugin', true, 'Counts beads'),
        ],
      })
    }),
  )
  renderCatalog()
  const user = userEvent.setup()
  const available = await screen.findByRole('region', { name: 'Not installed' })
  await user.click(within(available).getByRole('button', { name: 'Install' }))
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: 'Not installed' })).not.toBeInTheDocument(),
  )
  expect(
    within(screen.getByRole('region', { name: 'Installed' })).getByText('Module template'),
  ).toBeInTheDocument()
  expect(calls).toEqual(['install template'])
})

test('a card opens a details dialog that lists what the plugin adds and installs it', async () => {
  const calls = catalog({})
  // Once installed, the dialog shows the plugin's settings.
  templateSettings()
  renderCatalog()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Module template' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('Pages')).toBeInTheDocument()
  expect(within(dialog).getByText('Cards')).toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: 'Install' }))
  await waitFor(() => expect(calls).toEqual(['install template']))
  // Installed, the dialog offers "Uninstall" at its bottom, not a menu beside the close button.
  expect(await within(dialog).findByRole('button', { name: 'Uninstall' })).toBeInTheDocument()
  expect(
    within(dialog).queryByRole('button', { name: 'More actions for Module template' }),
  ).not.toBeInTheDocument()
})

test('uninstalling from a card asks first and can delete the data', async () => {
  const calls = catalog({ abacus: true })
  renderCatalog()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'More actions for abacus' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Uninstall' }))
  const confirm = await screen.findByRole('alertdialog')
  expect(within(confirm).getByText('Uninstall abacus?')).toBeInTheDocument()
  await user.click(within(confirm).getByRole('checkbox'))
  await user.click(within(confirm).getByRole('button', { name: 'Uninstall and delete data' }))
  await waitFor(() => expect(calls).toEqual(['uninstall abacus purge=true']))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  const card = (await screen.findByText('abacus')).closest('li')!
  expect(await within(card).findByRole('button', { name: 'Install' })).toBeInTheDocument()
})

test('deleting a plugin’s data leaves the rest of the remembered interface state', async () => {
  const calls = catalog({ abacus: true })
  const pins = [{ type: 'term', id: 't1' }]
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () =>
      HttpResponse.json({
        items: {
          'academics.pinned.p1': pins,
          // The server deletes the plugin's own keys with its data.
          ...(calls.length === 0 ? { 'pomodoro.active': 'i1' } : {}),
        },
      }),
    ),
  )
  const { queryClient } = renderCatalog()
  await prefetchUiPrefs(queryClient, ['academics.', 'pomodoro.'])
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'More actions for abacus' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Uninstall' }))
  const confirm = await screen.findByRole('alertdialog')
  await user.click(within(confirm).getByRole('checkbox'))
  await user.click(within(confirm).getByRole('button', { name: 'Uninstall and delete data' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())

  expect(await readUiPref(queryClient, 'academics.pinned.p1')).toEqual(pins)
  expect(await readUiPref(queryClient, 'pomodoro.active')).toBeUndefined()
})

/** The template plugin's account settings (namespace `plugin.template`). */
function templateSettings() {
  server.use(
    http.get(`${API}/me/settings-schemas`, () =>
      HttpResponse.json({
        items: [
          {
            namespace: 'plugin.template',
            levels: ['account'],
            plugin_id: 'template',
            json_schema: {
              type: 'object',
              properties: { compact: { type: 'boolean', default: false } },
            },
          },
        ],
      }),
    ),
    http.get(`${API}/me/settings/plugin.template`, () =>
      HttpResponse.json({
        namespace: 'plugin.template',
        scope_type: 'account',
        scope_id: null,
        values: { compact: false },
        sources: { compact: 'default' },
        inherited: {},
      }),
    ),
  )
}

test('uninstalling from the details dialog keeps it open and drops the plugin settings', async () => {
  const calls = catalog({ template: true })
  templateSettings()
  renderCatalog()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Module template' }))
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByText('Compact task list')).toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: 'Uninstall' }))
  const confirm = await screen.findByRole('alertdialog')
  await user.click(within(confirm).getByRole('button', { name: 'Uninstall' }))
  await waitFor(() => expect(calls).toEqual(['uninstall template purge=false']))
  expect(await within(dialog).findByRole('button', { name: 'Install' })).toBeInTheDocument()
  expect(screen.getByRole('dialog')).toBe(dialog)
  expect(within(dialog).queryByText('Compact task list')).not.toBeInTheDocument()
})

test('a failed uninstall keeps the confirmation open', async () => {
  const calls = catalog({ abacus: true }, { failUninstall: true })
  renderCatalog()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'More actions for abacus' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Uninstall' }))
  const confirm = await screen.findByRole('alertdialog')
  await user.click(within(confirm).getByRole('button', { name: 'Uninstall' }))
  await waitFor(() => expect(calls).toEqual(['uninstall abacus failed']))
  await waitFor(() =>
    expect(within(confirm).getByRole('button', { name: 'Uninstall' })).toBeEnabled(),
  )
  expect(screen.getByRole('alertdialog')).toBe(confirm)
})

test('Esc on the uninstall confirmation closes only the confirmation', async () => {
  catalog({ abacus: true })
  renderCatalog()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'abacus' }))
  const dialog = await screen.findByRole('dialog')
  await user.click(within(dialog).getByRole('button', { name: 'Uninstall' }))
  await screen.findByRole('alertdialog')
  // Esc before focus has moved into the confirmation (it moves a frame later; CI is often slower).
  within(dialog).getByRole('button', { name: 'Uninstall', hidden: true }).focus()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  expect(screen.getByRole('dialog')).toBe(dialog)
})
