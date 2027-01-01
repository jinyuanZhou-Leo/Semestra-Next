import type { AiStatusGet, UsageLimit } from '@semestra/api-client'
import { settingsValueUpdateMutation } from '@semestra/api-client/react-query'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { cacheChange, useOptimisticMutation } from '@/app/optimistic'
import { SettingRow, SettingsGroup } from '@/app/settings'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { aiStatusOptions } from '@/hooks/use-ai-status'
import { formatDate, formatUsd } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { FieldError } from '@/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/ui/input-group'
import { Progress } from '@/ui/progress'
import { USAGE_LIMIT_NAMESPACE, invalidateAi } from '../queries'

/** The monthly limit: an amount in dollars, or empty for none. */
function LimitRow({ saved }: { saved: number | null }) {
  const queryClient = useQueryClient()
  const id = 'ai-budget-limit'
  // What is typed and not saved yet; null shows the saved amount.
  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? saved?.toString() ?? ''
  const amount = text.trim() === '' ? null : Number(text)
  const update = useOptimisticMutation(settingsValueUpdateMutation(), {
    scope: 'ai-usage-limit',
    changes: ({ body }) => [
      cacheChange<AiStatusGet>({ queryKey: aiStatusOptions().queryKey, exact: true }, (status) => ({
        ...status,
        usage_limit: {
          ...status.usage_limit,
          monthly_limit_usd: body.values.monthly_limit_usd as number | null,
        },
      })),
    ],
    refresh: () => invalidateAi(queryClient),
  })
  const valid = amount === null || (Number.isFinite(amount) && amount > 0)
  const save = () => {
    if (!valid || amount === saved) return
    update.mutate(
      {
        path: { namespace: USAGE_LIMIT_NAMESPACE },
        body: { scope_type: 'account', values: { monthly_limit_usd: amount } },
      },
      { onSuccess: () => setDraft((now) => (now === draft ? null : now)) },
    )
  }
  return (
    <SettingRow
      searchId="limit"
      label={m.ai_usage_limit()}
      description={m.ai_usage_limit_description()}
      htmlFor={id}
      note={valid ? null : <FieldError>{m.ai_usage_limit_invalid()}</FieldError>}
    >
      <InputGroup className="w-36">
        <InputGroupAddon>
          <InputGroupText>$</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={id}
          type="text"
          inputMode="decimal"
          placeholder={m.ai_usage_limit_unlimited()}
          aria-invalid={valid ? undefined : true}
          value={text}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.key === 'Enter') save()
          }}
        />
      </InputGroup>
    </SettingRow>
  )
}

/** This month's estimated cost; with a limit, a bar that fills with it, its ends saying how much. */
function SpentRow({ limit }: { limit: UsageLimit }) {
  const max = limit.monthly_limit_usd
  const spent = formatUsd(limit.spent_usd)
  const date = formatDate(limit.resets_on)
  return (
    <SettingRow
      searchId="spent"
      label={m.ai_usage_spent()}
      description={limit.reached ? m.ai_usage_limit_reached({ date }) : m.ai_usage_resets({ date })}
    >
      {max === null ? (
        <span className="text-sm font-medium tabular-nums">{spent}</span>
      ) : (
        <div className="w-56 space-y-1.5">
          <Progress
            aria-label={m.ai_usage_spent()}
            value={Math.min(100, (limit.spent_usd / max) * 100)}
          />
          <div className="flex justify-between gap-4 text-xs text-muted-foreground tabular-nums">
            <span>{m.ai_usage_limit_used({ amount: spent })}</span>
            <span>
              {limit.reached
                ? m.ai_usage_limit_full()
                : m.ai_usage_limit_left({ amount: formatUsd(max - limit.spent_usd) })}
            </span>
          </div>
        </div>
      )}
    </SettingRow>
  )
}

/**
 * Account settings → AI → Budget (M06 §7): the monthly limit and what this month has used. Once
 * the month's estimated cost reaches the limit, background AI pauses; what the user starts runs.
 */
export function BudgetSection() {
  // This month's cost changes with every call, without an event.
  const status = useQuery({ ...aiStatusOptions(), refetchOnMount: 'always' })
  return (
    <AsyncBoundary query={status}>
      {({ usage_limit: limit }) => (
        <div className="space-y-6">
          <SettingsGroup>
            <LimitRow saved={limit.monthly_limit_usd} />
            <SpentRow limit={limit} />
          </SettingsGroup>
        </div>
      )}
    </AsyncBoundary>
  )
}
