import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { batchUpdateConfig, updateConfigKey } from '@/api/settings'
import { Button, Card, Input, Switch } from '@/components/ui/base'
import { Select } from '@/components/ui/form'
import {
  GROUP_TITLES, PAIRS, SETTINGS,
  displaySettingValue, formatPaiseToRupees, parseMoneyToPaise, parseSettingInput, parseWholeNumber,
  type ConfigPair, type ConfigSetting,
} from '@/config/configRegistry'

type Slab = { maxOrderValuePaise: string | null; feePaise: string }

function isConflict(cause: unknown): boolean {
  return cause instanceof Error && (cause as { code?: string }).code === 'CONCURRENT_MODIFICATION'
}

function ConflictOffer({ conflicted, onRefresh }: { conflicted: boolean; onRefresh: () => void }) {
  if (!conflicted) return null
  return (
    <p role="alert" className="flex items-center gap-2 text-xs font-semibold text-destructive">
      Another admin changed this setting.
      <Button size="sm" variant="outline" onClick={onRefresh}>Refresh</Button>
    </p>
  )
}

function SettingRow({ setting, value, revisions }: { setting: ConfigSetting; value: unknown; revisions: Record<string, string> }) {
  const client = useQueryClient()
  const refresh = () => void client.invalidateQueries({ queryKey: ['config'] })
  const [raw, setRaw] = useState(() => displaySettingValue(value, setting.kind))
  const [enabled, setEnabled] = useState(value === true)
  const [enumValue, setEnumValue] = useState(() => (typeof value === 'string' ? value : ''))
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    setRaw(displaySettingValue(value, setting.kind))
    setEnabled(value === true)
    setEnumValue(typeof value === 'string' ? value : '')
  }, [value, setting.kind])
  const mutation = useMutation({
    mutationFn: (next: unknown) => updateConfigKey(setting.key, next, revisions[setting.key]),
    onSuccess: async () => { await refresh(); setError(''); setSaved(true) },
    onError: (cause) => setError(isConflict(cause) ? '' : cause instanceof Error ? cause.message : 'Could not save this setting.'),
  })
  const save = () => {
    try {
      setError(''); setSaved(false)
      let next: unknown
      if (setting.kind === 'boolean') next = enabled
      else if (setting.kind === 'enum') next = enumValue
      else if (setting.kind === 'codEligibility') {
        next = { minCompletedPrepaidOrders: parseSettingInput(setting, raw) }
      } else {
        next = parseSettingInput(setting, raw)
      }
      mutation.mutate(next)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Check this value.') }
  }
  const disabled = mutation.isPending || value === undefined
  return (
    <div className="flex flex-wrap items-end gap-3 border-t border-border/60 py-3 first:border-0">
      <div className="min-w-56 flex-1">
        <p className="text-sm font-semibold">{setting.label}</p>
        <p className="text-xs text-muted-foreground">{setting.hint}</p>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <ConflictOffer conflicted={isConflict(mutation.error)} onRefresh={refresh} />
        {saved && <p role="status" className="text-xs text-brand-700">Saved</p>}
      </div>
      {setting.kind === 'boolean' ? (
        <Switch checked={enabled} onCheckedChange={setEnabled} disabled={disabled} />
      ) : setting.kind === 'enum' ? (
        <label className="flex items-center gap-1 text-sm">
          <Select value={enumValue} onValueChange={setEnumValue} disabled={disabled} options={(setting.options ?? []).map((option) => ({ value: option, label: option }))} />
        </label>
      ) : (
        <label className="flex items-center gap-1 text-sm">
          {setting.kind === 'money' && '₹'}
          {setting.kind === 'codEligibility' && <span className="text-xs text-muted-foreground">orders</span>}
          <Input type={setting.kind === 'time' ? 'time' : 'text'} inputMode={setting.kind === 'money' ? 'decimal' : 'numeric'} aria-label={setting.label} className="w-32" value={raw} disabled={disabled} onChange={(e) => { setSaved(false); setRaw(e.target.value) }} />
        </label>
      )}
      <Button size="sm" variant="outline" disabled={disabled} onClick={save}>{mutation.isPending ? 'Saving…' : 'Save'}</Button>
    </div>
  )
}

function PairRow({ pair, config, revisions }: { pair: ConfigPair; config: Record<string, unknown>; revisions: Record<string, string> }) {
  const client = useQueryClient()
  const refresh = () => void client.invalidateQueries({ queryKey: ['config'] })
  const [first, setFirst] = useState(() => displaySettingValue(config[pair.items[0].key], pair.kind))
  const [second, setSecond] = useState(() => displaySettingValue(config[pair.items[1].key], pair.kind))
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => { setFirst(displaySettingValue(config[pair.items[0].key], pair.kind)) }, [config[pair.items[0].key], pair.kind])
  useEffect(() => { setSecond(displaySettingValue(config[pair.items[1].key], pair.kind)) }, [config[pair.items[1].key], pair.kind])
  const mutation = useMutation({
    mutationFn: (changes: Array<{ key: string; value: unknown; expectedVersion?: string }>) => batchUpdateConfig(changes),
    onSuccess: async () => { await refresh(); setError(''); setSaved(true) },
    onError: (cause) => setError(isConflict(cause) ? '' : cause instanceof Error ? cause.message : 'Could not save these settings.'),
  })
  const missing = config[pair.items[0].key] === undefined || config[pair.items[1].key] === undefined
  const save = () => {
    try {
      setError(''); setSaved(false)
      const a = parseSettingInput(pair.items[0], first)
      const b = parseSettingInput(pair.items[1], second)
      const message = pair.validate(a as string | number, b as string | number)
      if (message) throw new Error(message)
      mutation.mutate([
        { key: pair.items[0].key, value: a, expectedVersion: revisions[pair.items[0].key] },
        { key: pair.items[1].key, value: b, expectedVersion: revisions[pair.items[1].key] },
      ])
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Check these values.') }
  }
  const disabled = mutation.isPending || missing
  return (
    <div className="flex flex-wrap items-end gap-3 border-t border-border/60 py-3 first:border-0">
      <div className="min-w-40 flex-1">
        <p className="text-sm font-semibold">{pair.items[0].label} / {pair.items[1].label}</p>
        <p className="text-xs text-muted-foreground">{pair.items[0].hint}</p>
        <p className="text-xs text-muted-foreground">{pair.items[1].hint}</p>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <ConflictOffer conflicted={isConflict(mutation.error)} onRefresh={refresh} />
        {saved && <p role="status" className="text-xs text-brand-700">Saved</p>}
      </div>
      <label className="flex items-center gap-1 text-sm">
        {pair.kind === 'money' && '₹'}
        <Input type="text" inputMode={pair.kind === 'money' ? 'decimal' : 'numeric'} aria-label={pair.items[0].label} className="w-28" value={first} disabled={disabled} onChange={(e) => { setSaved(false); setFirst(e.target.value) }} />
      </label>
      <label className="flex items-center gap-1 text-sm">
        {pair.kind === 'money' && '₹'}
        <Input type="text" inputMode={pair.kind === 'money' ? 'decimal' : 'numeric'} aria-label={pair.items[1].label} className="w-28" value={second} disabled={disabled} onChange={(e) => { setSaved(false); setSecond(e.target.value) }} />
      </label>
      <Button size="sm" variant="outline" disabled={disabled} onClick={save}>{mutation.isPending ? 'Saving…' : 'Save'}</Button>
    </div>
  )
}

function FeeSlabs({ value, revisions }: { value: unknown; revisions: Record<string, string> }) {
  const client = useQueryClient()
  const refresh = () => void client.invalidateQueries({ queryKey: ['config'] })
  const [rows, setRows] = useState<Array<{ ceiling: string; fee: string }>>([])
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => { if (Array.isArray(value)) setRows((value as Slab[]).map(row => ({ ceiling: row.maxOrderValuePaise === null ? '' : formatPaiseToRupees(row.maxOrderValuePaise), fee: formatPaiseToRupees(row.feePaise) }))) }, [value])
  const mutation = useMutation({ mutationFn: (next: Slab[]) => updateConfigKey('deliveryFeeSlabs', next, revisions.deliveryFeeSlabs), onSuccess: async () => { await refresh(); setError(''); setSaved(true) }, onError: (cause) => setError(isConflict(cause) ? '' : cause instanceof Error ? cause.message : 'Could not save delivery fees.') })
  const change = (index: number, field: 'ceiling' | 'fee', text: string) => { setSaved(false); setRows(current => current.map((row, i) => i === index ? { ...row, [field]: text } : row)) }
  const save = () => { try { if (!rows.length || rows.length > 20) throw new Error('Add between 1 and 20 fee ranges.'); let previous = -1n; const next = rows.map((row, i) => { const ceiling = row.ceiling.trim() ? parseMoneyToPaise(row.ceiling) : null; if (ceiling === null && i !== rows.length - 1) throw new Error('Only the last range can be open-ended.'); if (ceiling !== null && BigInt(ceiling) <= previous) throw new Error('Order limits must increase in each range.'); if (ceiling !== null) previous = BigInt(ceiling); return { maxOrderValuePaise: ceiling, feePaise: parseMoneyToPaise(row.fee) } }); setError(''); setSaved(false); mutation.mutate(next) } catch (cause) { setError(cause instanceof Error ? cause.message : 'Check the fee ranges.') } }
  const disabled = mutation.isPending || value === undefined
  return <Card className="space-y-3 p-5"><h3 className="font-semibold">Delivery fee ranges</h3><p className="text-xs text-muted-foreground">Set each order-value limit and its delivery fee. Leave the final limit empty for all larger orders.</p>{rows.map((row, index) => <div key={index} className="flex flex-wrap items-center gap-2 text-sm"><span>Up to ₹</span><Input className="w-28" value={row.ceiling} onChange={e => change(index, 'ceiling', e.target.value)} aria-label={`Order limit ${index + 1}`} placeholder="No limit" disabled={disabled} /><span>Fee ₹</span><Input className="w-28" value={row.fee} onChange={e => change(index, 'fee', e.target.value)} aria-label={`Delivery fee ${index + 1}`} disabled={disabled} /><Button variant="outline" size="sm" disabled={rows.length <= 1 || disabled} onClick={() => setRows(current => current.filter((_, i) => i !== index))}>Remove</Button></div>)}
    <div className="flex gap-2"><Button size="sm" variant="outline" disabled={rows.length >= 20 || disabled} onClick={() => setRows(current => [...current, { ceiling: '', fee: '0.00' }])}>Add range</Button><Button size="sm" disabled={disabled} onClick={save}>{mutation.isPending ? 'Saving…' : 'Save fees'}</Button></div>{error && <p role="alert" className="text-xs text-destructive">{error}</p>}<ConflictOffer conflicted={isConflict(mutation.error)} onRefresh={refresh} />{saved && <p role="status" className="text-xs text-brand-700">Saved</p>}</Card>
}

interface TaxRule { appliesTo: string; taxBps: string; split: string }
const TAX_KINDS = ['DELIVERY', 'HANDLING', 'SMALL_CART', 'SURGE', 'ALL']
const TAX_SPLITS = ['CGST_SGST', 'IGST']
function FeeTaxRules({ value, revisions }: { value: unknown; revisions: Record<string, string> }) {
  const client = useQueryClient()
  const refresh = () => void client.invalidateQueries({ queryKey: ['config'] })
  const [rows, setRows] = useState<TaxRule[]>([])
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (Array.isArray(value)) setRows((value as Array<{ appliesTo: string; taxBps: number; split: string }>).map((row) => ({ appliesTo: row.appliesTo, taxBps: String(row.taxBps), split: row.split })))
  }, [value])
  const mutation = useMutation({
    mutationFn: (next: Array<{ appliesTo: string; taxBps: number; split: string }>) => updateConfigKey('feeTaxRules', next, revisions.feeTaxRules),
    onSuccess: async () => { await refresh(); setError(''); setSaved(true) },
    onError: (cause) => setError(isConflict(cause) ? '' : cause instanceof Error ? cause.message : 'Could not save fee tax rules.'),
  })
  const change = (index: number, field: keyof TaxRule, text: string) => { setSaved(false); setRows((current) => current.map((row, i) => (i === index ? { ...row, [field]: text } : row))) }
  const save = () => {
    try {
      if (rows.length > 20) throw new Error('Add at most 20 fee tax rules.')
      const next = rows.map((row) => {
        if (!TAX_KINDS.includes(row.appliesTo)) throw new Error('Choose a fee kind for every rule.')
        if (!TAX_SPLITS.includes(row.split)) throw new Error('Choose a tax split for every rule.')
        const taxBps = parseWholeNumber(row.taxBps)
        if (taxBps < 0 || taxBps > 10000) throw new Error('Tax rate must be between 0 and 10000 basis points.')
        return { appliesTo: row.appliesTo, taxBps, split: row.split }
      })
      setError(''); setSaved(false); mutation.mutate(next)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Check the fee tax rules.') }
  }
  const disabled = mutation.isPending || !Array.isArray(value)
  return (
    <Card className="space-y-3 p-5">
      <h3 className="font-semibold">Fee tax rules</h3>
      <p className="text-xs text-muted-foreground">Tax per fee kind, in basis points (100 = 1%). Choose whether tax is split as CGST+SGST or charged as IGST.</p>
      {rows.map((row, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2 text-sm">
          <Select value={row.appliesTo} onValueChange={(v) => change(index, 'appliesTo', v)} options={TAX_KINDS.map((kind) => ({ value: kind, label: kind }))} />
          <Input className="w-24" value={row.taxBps} onChange={(e) => change(index, 'taxBps', e.target.value)} aria-label={`Tax rate ${index + 1}`} placeholder="bps" disabled={disabled} />
          <span className="text-xs text-muted-foreground">bps</span>
          <Select value={row.split} onValueChange={(v) => change(index, 'split', v)} options={TAX_SPLITS.map((split) => ({ value: split, label: split }))} />
          <Button variant="outline" size="sm" disabled={disabled} onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>Remove</Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={rows.length >= 20 || disabled} onClick={() => setRows((current) => [...current, { appliesTo: 'DELIVERY', taxBps: '0', split: 'CGST_SGST' }])}>Add tax rule</Button>
        <Button size="sm" disabled={disabled} onClick={save}>{mutation.isPending ? 'Saving…' : 'Save tax rules'}</Button>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <ConflictOffer conflicted={isConflict(mutation.error)} onRefresh={refresh} />
      {saved && <p role="status" className="text-xs text-brand-700">Saved</p>}
    </Card>
  )
}

export function OperationalSettings({ config, configRevisions }: { config: Record<string, unknown>; configRevisions?: Record<string, string> }) {
  const revisions = configRevisions ?? {}
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">These settings apply across the business. Store-specific hours and capacity are managed under Stores.</p>
      <FeeSlabs value={config.deliveryFeeSlabs} revisions={revisions} />
      <FeeTaxRules value={config.feeTaxRules} revisions={revisions} />
      {GROUP_TITLES.map((title) => {
        const items = SETTINGS.filter((setting) => setting.group === title)
        const pairItems = PAIRS.filter((pair) => pair.items[0].group === title)
        if (!items.length && !pairItems.length) return null
        return (
          <Card key={title} className="px-5 py-3">
            <h3 className="pb-2 font-semibold">{title}</h3>
            {pairItems.map((pair) => <PairRow key={pair.items[0].key} pair={pair} config={config} revisions={revisions} />)}
            {items.map((setting) => <SettingRow key={setting.key} setting={setting} value={config[setting.key]} revisions={revisions} />)}
          </Card>
        )
      })}
    </div>
  )
}
