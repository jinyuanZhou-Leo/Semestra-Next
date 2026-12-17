import type { AgentCallOut } from '@semestra/api-client'
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  MessageCircleQuestion,
  PencilLine,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { type KeyboardEvent, type ReactNode, useState } from 'react'
import { preload } from '@/app/extensions'
import { EditForm } from '../on-demand'
import { OnDemand } from '@/components/OnDemand'
import { isEditable } from '@/app/hotkeys'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/ui/input-group'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/ui/item'
import { Kbd } from '@/ui/kbd'
import { Label } from '@/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { cn } from '@/lib/utils'
import { ScrollArea } from '@/ui/scroll-area'
import { capabilityTitle } from '../labels'
import { ASK_USER } from '../transcript'
import type { Decision } from '../use-chat'
import { INPUT_FRAME, SmoothHeight, Swap } from './motion'
import {
  type Conflict,
  ConflictList,
  FRAMED_LIST,
  ProposalChanges,
  editableFields,
  proposalChanges,
} from './ProposalCard'
import { summarize, useCardTitles } from './Receipts'

type Option = { label: string; description?: string }
type Question = { question: string; options: Option[]; recommended?: number | null }

export const questionOf = (proposal: AgentCallOut) => proposal.args as Question

/** What the user answered a question with: their words, or null when they skipped it. */
export function answerOf(proposal: AgentCallOut): string | null {
  const result = proposal.result as { answer?: unknown } | null
  return proposal.status === 'executed' && typeof result?.answer === 'string' ? result.answer : null
}

function SendButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <InputGroupButton
            size="icon-sm"
            variant="default"
            className="rounded-full"
            aria-label={m.assistant_send()}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        <ArrowUp />
      </TooltipTrigger>
      <TooltipContent>{m.assistant_send()}</TooltipContent>
    </Tooltip>
  )
}

/** Moves between the waiting cards when there is more than one. */
function Pager({
  index,
  count,
  onMove,
}: {
  index: number
  count: number
  onMove: (to: number) => void
}) {
  if (count < 2) return null
  return (
    <div className="-my-1 flex shrink-0 items-center text-xs text-muted-foreground tabular-nums">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={m.assistant_pending_previous()}
        disabled={index === 0}
        onClick={() => onMove(index - 1)}
      >
        <ChevronLeft />
      </Button>
      {m.assistant_pending_position({ index: index + 1, count })}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={m.assistant_pending_next()}
        disabled={index === count - 1}
        onClick={() => onMove(index + 1)}
      >
        <ChevronRight />
      </Button>
    </div>
  )
}

/**
 * The card in the input's place: a header (icon, title, pager, `end`), its body and, unless
 * `reply` is null, a one-line box at the bottom where typing answers it (Enter sends).
 */
function Panel({
  label,
  icon,
  title,
  pager,
  end,
  children,
  reply,
  onKeyDown,
}: {
  label: string
  icon: ReactNode
  title: ReactNode
  pager: ReactNode
  end?: ReactNode
  children: ReactNode
  reply: {
    value: string
    onChange: (v: string) => void
    placeholder: string
    onSend: () => void
    disabled: boolean
  } | null
  onKeyDown?: (event: KeyboardEvent) => void
}) {
  return (
    // Same frame as the input it stands in for; its focus ring shows while typing a reply.
    <InputGroup
      aria-label={label}
      className={cn('h-auto flex-col items-stretch', INPUT_FRAME)}
      onKeyDown={onKeyDown}
    >
      <div className="flex items-start gap-2 px-4 pt-3 pb-1 text-sm leading-5">
        {/* As tall as one line of the title, so the icon is centred on its first line. */}
        <span className="flex h-5 shrink-0 items-center text-muted-foreground [&>svg]:size-4">
          {icon}
        </span>
        <div className="min-w-0 flex-1">{title}</div>
        {pager}
        {end}
      </div>
      {children}
      {reply ? (
        <div className="flex h-11 items-center border-t">
          <InputGroupInput
            className="px-4"
            aria-label={reply.placeholder}
            placeholder={reply.placeholder}
            value={reply.value}
            onChange={(event) => reply.onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              if (reply.value.trim() && !reply.disabled) reply.onSend()
            }}
          />
          <InputGroupAddon align="inline-end">
            <SendButton disabled={reply.disabled || !reply.value.trim()} onClick={reply.onSend} />
          </InputGroupAddon>
        </div>
      ) : null}
    </InputGroup>
  )
}

function QuestionPanel({
  proposal,
  disabled,
  pager,
  onDecide,
}: {
  proposal: AgentCallOut
  disabled: boolean
  pager: ReactNode
  onDecide: (decision: Decision) => void
}) {
  const [text, setText] = useState('')
  const { question, options, recommended } = questionOf(proposal)
  const answer = (value: string) =>
    onDecide({ proposalId: proposal.id, decision: 'answer', answer: value })

  // With the focus in the card (not in the text box), 1–4 pick an option.
  function pick(event: KeyboardEvent) {
    if (disabled || isEditable(event.target) || event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    const option = options[Number(event.key) - 1]
    if (!option) return
    event.preventDefault()
    answer(option.label)
  }

  return (
    <Panel
      label={question}
      icon={<MessageCircleQuestion />}
      title={<p className="font-medium">{question}</p>}
      pager={pager}
      end={
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                className="-my-1"
                aria-label={m.assistant_question_skip()}
                disabled={disabled}
                onClick={() => onDecide({ proposalId: proposal.id, decision: 'reject' })}
              />
            }
          >
            <X />
          </TooltipTrigger>
          <TooltipContent>{m.assistant_question_skip()}</TooltipContent>
        </Tooltip>
      }
      reply={{
        value: text,
        onChange: setText,
        placeholder: m.assistant_question_placeholder(),
        onSend: () => answer(text.trim()),
        disabled,
      }}
      onKeyDown={pick}
    >
      <div className="flex flex-col px-1.5 pb-1.5">
        {options.map((option, index) => (
          <Item
            key={option.label}
            size="xs"
            className="items-start rounded-xl text-left hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
            render={
              <button
                type="button"
                disabled={disabled}
                aria-label={[option.label, option.description].filter(Boolean).join(', ')}
              />
            }
            onClick={() => answer(option.label)}
          >
            <Kbd>{index + 1}</Kbd>
            <ItemContent className="gap-0.5">
              {/* As tall as the number, so both centre on the same line. */}
              <ItemTitle className="min-h-5.5">
                {option.label}
                {index === recommended ? (
                  <span className="text-xs font-normal text-primary">
                    {m.assistant_question_recommended()}
                  </span>
                ) : null}
              </ItemTitle>
              {option.description ? <ItemDescription>{option.description}</ItemDescription> : null}
            </ItemContent>
          </Item>
        ))}
      </div>
    </Panel>
  )
}

type Choices = {
  /** Changes of the group the user took out: rejected when the rest are approved. */
  left: ReadonlySet<string>
  /** Changes edited before approving, by id: their new arguments. */
  edits: Readonly<Record<string, Record<string, unknown>>>
}

/** Several changes of the same kind waiting together (three new to-dos): a row each, which can
 * be edited or left out before approving the rest together. */
function GroupRows({
  proposals,
  choices,
  disabled,
  onEdit,
  onToggle,
}: {
  proposals: readonly AgentCallOut[]
  choices: Choices
  disabled: boolean
  onEdit: (id: string) => void
  onToggle: (id: string) => void
}) {
  const cardTitles = useCardTitles()
  return (
    <ScrollArea className={cn(FRAMED_LIST, 'text-sm')}>
      <ul className="divide-y">
        {proposals.map((proposal) => {
          const left = choices.left.has(proposal.id)
          const edited = proposal.id in choices.edits
          const rows = summarize(
            proposalChanges(proposal),
            (proposal.preview as { target?: string } | null)?.target ?? '',
            proposal.effect === 'destructive',
            cardTitles,
          )
          return (
            <li key={proposal.id} className="flex items-start gap-2 px-3 py-2">
              <div className={cn('min-w-0 flex-1 space-y-1', left && 'text-muted-foreground')}>
                {rows.map((row) => (
                  <div key={row.key} className="space-y-0.5">
                    <p
                      className={cn(
                        'line-clamp-2 font-medium wrap-anywhere',
                        left && 'line-through',
                      )}
                    >
                      {row.heading}
                    </p>
                    {row.details.length > 0 ? (
                      <p className="text-muted-foreground wrap-anywhere">
                        {row.details.join(' · ')}
                      </p>
                    ) : null}
                  </div>
                ))}
                {left || edited ? (
                  <p className="text-xs text-muted-foreground">
                    {left ? m.assistant_proposal_left_out() : m.assistant_proposal_edited()}
                  </p>
                ) : null}
              </div>
              <div className="-my-1 flex shrink-0 items-center">
                {!left && editableFields(proposal).length > 0 ? (
                  <RowAction
                    label={m.assistant_proposal_edit_one()}
                    disabled={disabled}
                    onClick={() => onEdit(proposal.id)}
                    onPrepare={() => void preload(EditForm)}
                  >
                    <PencilLine />
                  </RowAction>
                ) : null}
                <RowAction
                  label={left ? m.assistant_proposal_put_back() : m.assistant_proposal_leave_out()}
                  disabled={disabled}
                  onClick={() => onToggle(proposal.id)}
                >
                  {left ? <Undo2 /> : <X />}
                </RowAction>
              </div>
            </li>
          )
        })}
      </ul>
    </ScrollArea>
  )
}

function RowAction({
  label,
  disabled,
  onClick,
  onPrepare,
  children,
}: {
  label: string
  disabled: boolean
  onClick: () => void
  /** Starts loading what the click opens, on hover or focus. */
  onPrepare?: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            onPointerEnter={onPrepare}
            onFocus={onPrepare}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/**
 * A change Sem wants to make, or several of the same kind together: what it changes, and
 * approve (named for what it does: "Delete" for a delete), edit, reject; typing rejects it with
 * what to do instead. In a group each row can be edited or left out, and approving sends the
 * rest. "Don't ask again" names the kind of change it covers.
 */
function ConfirmPanel({
  proposals,
  disabled,
  pager,
  others,
  onDecide,
  onDecideAll,
}: {
  /** One change, or several of the same capability. */
  proposals: readonly AgentCallOut[]
  disabled: boolean
  pager: ReactNode
  /** Changes waiting besides these, which "approve all" also approves. */
  others: number
  onDecide: (decisions: Decision[]) => void
  /** Approves the other changes along with this card's decisions, rows left out included. */
  onDecideAll: (decisions: Decision[]) => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [remember, setRemember] = useState(false)
  const [text, setText] = useState('')
  const [keep, setKeep] = useState<Record<string, boolean>>({})
  const [choices, setChoices] = useState<Choices>({ left: new Set(), edits: {} })
  const proposal = proposals[0] as AgentCallOut
  const single = proposals.length === 1
  const kept = proposals.filter((p) => !choices.left.has(p.id)).length
  const conflicts = (proposal.preview as { conflicts?: Conflict[] } | null)?.conflicts ?? []
  const destructive = proposal.effect === 'destructive'
  const name = capabilityTitle(proposal.capability)
  const title = single ? name : m.assistant_proposal_group_title({ name, count: proposals.length })
  const target = single ? (proposal.preview as { target?: string } | null)?.target : undefined
  const edited = proposals.find((p) => p.id === editing)
  // The change stays shown until the form's code is there, so the card does not empty and grow.
  const edit = (id: string) => void preload(EditForm).then(() => setEditing(id))
  const rejectAll = (reason?: string) =>
    onDecide(proposals.map((p) => ({ proposalId: p.id, decision: 'reject', reason })))
  const decisions = () =>
    proposals.map((p): Decision => {
      if (choices.left.has(p.id)) return { proposalId: p.id, decision: 'reject' }
      const args = choices.edits[p.id]
      return args
        ? { proposalId: p.id, decision: 'edit', args, remember, keep }
        : { proposalId: p.id, decision: 'approve', remember, keep }
    })
  const approve = () => onDecide(decisions())
  const toggle = (id: string) =>
    setChoices((current) => {
      const left = new Set(current.left)
      if (!left.delete(id)) left.add(id)
      return { ...current, left }
    })
  let approveLabel = m.assistant_proposal_approve()
  if (destructive) {
    approveLabel = single
      ? m.assistant_proposal_delete()
      : m.assistant_proposal_delete_count({ count: kept })
  } else if (!single) {
    approveLabel = m.assistant_proposal_approve_count({ count: kept })
  }

  return (
    <Panel
      label={title}
      icon={destructive ? <Trash2 /> : <PencilLine />}
      title={
        <>
          <p className="font-medium">{title}</p>
          {target ? <p className="text-sm text-muted-foreground wrap-anywhere">{target}</p> : null}
        </>
      }
      pager={pager}
      reply={
        edited
          ? null
          : {
              value: text,
              onChange: setText,
              placeholder: m.assistant_proposal_instruct_placeholder(),
              onSend: () => rejectAll(text.trim()),
              disabled,
            }
      }
    >
      {edited ? (
        <div className="px-4 pt-2 pb-3">
          <OnDemand open onFailed={() => setEditing(null)}>
            <EditForm
              key={edited.id}
              proposal={edited}
              initial={choices.edits[edited.id]}
              submitLabel={single ? undefined : m.common_save()}
              disabled={disabled}
              onCancel={() => setEditing(null)}
              onSubmit={(args) => {
                if (single) {
                  onDecide([{ proposalId: edited.id, decision: 'edit', args, remember, keep }])
                  return
                }
                setChoices((current) => ({
                  ...current,
                  edits: { ...current.edits, [edited.id]: args },
                }))
                setEditing(null)
              }}
            />
          </OnDemand>
        </div>
      ) : (
        <>
          <div className="px-4 pt-1 pb-3 pl-10">
            {single ? (
              <ProposalChanges proposal={proposal} />
            ) : (
              <GroupRows
                proposals={proposals}
                choices={choices}
                disabled={disabled}
                onEdit={edit}
                onToggle={toggle}
              />
            )}
          </div>
          {conflicts.length > 0 ? (
            <div className="px-4 pb-3 pl-10">
              <ConflictList
                conflicts={conflicts}
                keep={keep}
                disabled={disabled}
                onChange={(key, value) => setKeep((current) => ({ ...current, [key]: value }))}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3">
            {proposal.effect === 'write' ? (
              <Label className="text-xs font-normal text-muted-foreground">
                <Checkbox checked={remember} onCheckedChange={(checked) => setRemember(checked)} />
                {m.assistant_proposal_remember_for({ action: name })}
              </Label>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              {others > 0 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => onDecideAll(decisions())}
                >
                  {m.assistant_proposal_approve_all({ count: others + kept })}
                </Button>
              ) : null}
              <Button variant="outline" size="sm" disabled={disabled} onClick={() => rejectAll()}>
                {m.assistant_proposal_reject()}
              </Button>
              {single && editableFields(proposal).length > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => edit(proposal.id)}
                  onPointerEnter={() => void preload(EditForm)}
                  onFocus={() => void preload(EditForm)}
                >
                  {m.assistant_proposal_edit()}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={destructive ? 'destructive' : 'default'}
                disabled={disabled || kept === 0}
                onClick={approve}
              >
                {approveLabel}
              </Button>
            </div>
          </div>
        </>
      )}
    </Panel>
  )
}

/** The waiting cards as the dock shows them: a question alone, and changes of the same kind
 * that wait together (one per call of the same capability) as one card. A change with
 * conflicts to choose on stays alone. */
function groupCards(proposals: readonly AgentCallOut[]): AgentCallOut[][] {
  const groups: AgentCallOut[][] = []
  const alone = (p: AgentCallOut) =>
    p.capability === ASK_USER ||
    ((p.preview as { conflicts?: unknown[] } | null)?.conflicts?.length ?? 0) > 0
  for (const proposal of proposals) {
    const group = alone(proposal)
      ? undefined
      : groups.find((g) => !alone(g[0] as AgentCallOut) && g[0]?.capability === proposal.capability)
    if (group) group.push(proposal)
    else groups.push([proposal])
  }
  return groups
}

/**
 * What Sem waits on, in the input's place (M12 §3.5, §6.1): its questions and the changes it
 * wants to make, one at a time. A question is answered by picking an option or typing; a change
 * is approved, edited or rejected, and typing tells Sem what to do instead. Once decided, a
 * question stays in the conversation as question and answer, a change as a step line.
 */
export function PendingDock({
  proposals,
  disabled,
  onDecide,
}: {
  /** The waiting cards, oldest first. */
  proposals: readonly AgentCallOut[]
  disabled: boolean
  onDecide: (decisions: Decision[]) => void
}) {
  const [chosen, setChosen] = useState<string | null>(null)
  const [direction, setDirection] = useState(0)
  const groups = groupCards(proposals)
  const found = groups.findIndex((g) => g[0]?.id === chosen)
  const index = found < 0 ? 0 : found
  const current = groups[index]
  const first = current?.[0]
  if (!current || !first) return null
  const pager = (
    <Pager
      index={index}
      count={groups.length}
      onMove={(to) => {
        setDirection(to > index ? 1 : -1)
        setChosen(groups[to]?.[0]?.id ?? null)
      }}
    />
  )
  const changes = proposals.filter((p) => p.capability !== ASK_USER)
  return (
    // Paging slides sideways; the next card after a decision comes up from below.
    <SmoothHeight>
      <Swap itemKey={first.id} direction={found < 0 ? 0 : direction}>
        {first.capability === ASK_USER ? (
          <QuestionPanel
            proposal={first}
            disabled={disabled}
            pager={pager}
            onDecide={(decision) => onDecide([decision])}
          />
        ) : (
          <ConfirmPanel
            proposals={current}
            disabled={disabled}
            pager={pager}
            others={changes.length - current.length}
            onDecide={onDecide}
            onDecideAll={(mine) => {
              const own = new Set(current.map((p) => p.id))
              onDecide([
                ...mine,
                ...changes
                  .filter((p) => !own.has(p.id))
                  .map((p) => ({ proposalId: p.id, decision: 'approve' as const })),
              ])
            }}
          />
        )}
      </Swap>
    </SmoothHeight>
  )
}
