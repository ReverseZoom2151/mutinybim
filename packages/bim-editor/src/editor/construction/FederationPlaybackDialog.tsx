'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  isFederationDate, prepareFederationMilestone, readFederationMilestone, sha256HexOf,
  type FederationFrameMode, type FederationMilestone,
} from '@permitzip/bim-kernel'
import { federatedServiceClearanceExample, federationInspectionExample, inspectFederation, prepareFederationInspection, type PreparedFederationInspection } from '@permitzip/bim-lint'
import {
  Alert, AlertDescription, Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Field, Input, Label, NativeSelect,
} from '@permitzip/bim-ui'
import { usePortalContainer } from '../../ui/overlay-boundary'
import { initPartGeometry } from '../../contracts/bim/part-geometry'
import { FederationViewport } from './FederationViewport'
import { federationPlaybackDates, readPlaybackSnapshot, selectPlaybackFrame } from './federation-playback'

const MiB = 1024 * 1024
const FILE_LIMIT = 48 * MiB
const TOTAL_LIMIT = 128 * MiB
const MEMBER_LIMIT = 1500
const geometryLabel = {
  included: 'Visible',
  'outside-date-filter': 'Excluded by date or discipline',
  'source-unavailable': 'Source unavailable',
  'no-3d-geometry': 'No 3D geometry',
} as const
const plannedLabel = {
  'not-scheduled': 'No plan', 'planned-not-started': 'Not due', 'planned-in-progress': 'In progress', 'planned-complete': 'Due by date',
} as const
const observedLabel = {
  'not-observed': 'No observation', 'not-started': 'Not started', 'in-progress': 'In progress', complete: 'Complete',
} as const

const inspectionCoverage = {
  'native-solids': 'Measured native solid', 'mesh-bounds': 'Mesh bounds only', 'linked-bounds': 'Linked bounds only',
  'reference-only': '2D source reference only', 'missing-source': 'Source unavailable',
  'missing-geometry': 'No 3D geometry', excluded: 'Excluded by date or discipline',
} as const

export function FederationPlaybackDialog({ onClose }: { readonly onClose: () => void }) {
  const portal = usePortalContainer()
  const [milestones, setMilestones] = useState<readonly FederationMilestone[]>([])
  const [snapshots, setSnapshots] = useState<ReadonlyMap<string, Uint8Array>>(new Map())
  const [activeId, setActiveId] = useState('')
  const [day, setDay] = useState('')
  const [mode, setMode] = useState<FederationFrameMode>('coordination')
  const [prepared, setPrepared] = useState<PreparedFederationInspection | null>(null)
  const [busy, setBusy] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [rowPage, setRowPage] = useState(0)
  const [disciplineFilter, setDisciplineFilter] = useState<readonly string[] | undefined>()
  const [sectionMm, setSectionMm] = useState<number | undefined>()
  const [searchMm, setSearchMm] = useState('100')
  const [linkedGeometry, setLinkedGeometry] = useState<'bounds' | 'pinned-solids'>('bounds')
  const [inspection, setInspection] = useState<{ readonly key: string; readonly report: ReturnType<typeof inspectFederation> } | null>(null)
  const candidate = milestones.find((milestone) => milestone.sha256 === activeId)
  const dates = useMemo(() => prepared ? federationPlaybackDates(prepared.milestone) : [], [prepared])
  const next = dates.find((item) => item > day)
  const previous = dates.findLast((item) => item < day)
  const isDay = isFederationDate(day)
  const view = useMemo(() => prepared && isDay
    ? selectPlaybackFrame(prepared.frame, prepared.milestone, day, mode, disciplineFilter) : null, [prepared, day, isDay, mode, disciplineFilter])
  const disciplines = [...new Set(prepared?.frame.sources.map((row) => row.discipline) ?? [])]
  const inspectionKey = JSON.stringify([prepared?.frame.milestoneSha256, day, mode, disciplineFilter, searchMm, linkedGeometry])
  const currentInspection = inspection?.key === inspectionKey ? inspection.report : null
  const byMember = new Map(currentInspection?.coverage.map((row) => [row.memberId, row]))
  const bounds = prepared?.frame.scene.boundsMm

  useEffect(() => {
    if (!playing || !next) return
    const timer = window.setTimeout(() => {
      setDay(next)
      if (next === dates[dates.length - 1]) setPlaying(false)
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [playing, next, dates])

  const report = (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure))
  const reset = () => {
    setPrepared(null)
    setPlaying(false)
    setRowPage(0)
    setUnavailable(null)
    setDisciplineFilter(undefined)
    setSectionMm(undefined)
    setInspection(null)
    setLinkedGeometry('bounds')
  }

  async function loadMilestones(files: readonly File[]) {
    setBusy(true)
    setError(null)
    try {
      if (files.length > 16) throw new Error('Review at most 16 milestones at once.')
      const byId = new Map(milestones.map((item) => [item.sha256, item]))
      for (const file of files) {
        if (file.size > 4 * MiB) throw new Error('A milestone receipt must be 4 MB or smaller.')
        const milestone = readFederationMilestone(JSON.parse(await file.text()))
        if (milestone.plan.members.length > MEMBER_LIMIT) throw new Error('The local playback preview supports 1,500 members per milestone. Use mutiny coordinate frame for a larger frame.')
        byId.set(milestone.sha256, milestone)
      }
      if (byId.size > 16) throw new Error('Review at most 16 milestones at once.')
      const all = [...byId.values()].sort((a, b) => a.plan.reviewedOn.localeCompare(b.plan.reviewedOn) || a.plan.milestoneId.localeCompare(b.plan.milestoneId))
      const parents = new Set(all.map((item) => item.previousSha256))
      const newest = all.findLast((item) => !parents.has(item.sha256))
      if (!newest) return
      if (all.some((item) => item.plan.projectId !== newest.plan.projectId || item.plan.frameId !== newest.plan.frameId)) {
        throw new Error('Choose a single project and coordinate frame for this playback session.')
      }
      for (const item of all) {
        const parent = item.previousSha256 ? byId.get(item.previousSha256) : undefined
        if (parent) prepareFederationMilestone(item.plan, parent)
      }
      reset()
      setMilestones(all)
      setActiveId(newest.sha256)
      setDay(newest.plan.reviewedOn)
    } catch (failure) {
      report(failure)
    } finally { setBusy(false) }
  }

  async function loadSnapshots(files: readonly File[]) {
    setBusy(true)
    setError(null)
    try {
      const known = new Set(milestones.flatMap((item) => item.plan.sources.map((source) => source.contentSha256)))
      const byDigest = new Map(snapshots)
      if (files.length > 32) throw new Error('Choose at most 32 source snapshots at once.')
      let total = [...byDigest.values()].reduce((sum, bytes) => sum + bytes.length, 0)
      for (const file of files) {
        if (file.size > FILE_LIMIT) throw new Error('A source snapshot must be 48 MB or smaller for local playback.')
        const bytes = new Uint8Array(await file.arrayBuffer())
        const digest = sha256HexOf(bytes)
        if (!known.has(digest)) throw new Error(`${file.name} does not match any loaded milestone source. Select the original saved revision.`)
        if (byDigest.has(digest)) continue
        total += bytes.length
        if (total > TOTAL_LIMIT) throw new Error('The selected source snapshots exceed the 128 MB budget for local playback.')
        byDigest.set(digest, bytes)
      }
      reset()
      setSnapshots(byDigest)
    } catch (failure) {
      report(failure)
    } finally { setBusy(false) }
  }

  async function prepare(milestone: FederationMilestone) {
    setBusy(true)
    setError(null)
    reset()
    try {
      await initPartGeometry()
      setPrepared(prepareFederationInspection(milestone, {
        bytesFor: (source) => snapshots.get(source.contentSha256),
        modelFrom: readPlaybackSnapshot,
      }))
    } catch (failure) {
      report(failure)
    } finally { setBusy(false) }
  }

  async function loadSample(service = false) {
    setBusy(true)
    setError(null)
    reset()
    try {
      const fixture = service ? federatedServiceClearanceExample() : federationInspectionExample()
      const files = new Map(fixture.snapshots.map(({ nativeJson }) => {
        const bytes = new TextEncoder().encode(nativeJson)
        return [sha256HexOf(bytes), bytes] as const
      }))
      await initPartGeometry()
      const local = prepareFederationInspection(fixture.milestone, {
        bytesFor: (source) => files.get(source.contentSha256), modelFrom: readPlaybackSnapshot,
      })
      setMilestones([fixture.earlier, fixture.milestone])
      setSnapshots(files)
      setActiveId(fixture.milestone.sha256)
      setDay(fixture.milestone.plan.reviewedOn)
      setMode('coordination')
      setSearchMm(service ? '50' : '100')
      setLinkedGeometry(service ? 'pinned-solids' : 'bounds')
      setPrepared(local)
    } catch (failure) {
      report(failure)
    } finally { setBusy(false) }
  }

  function runInspection() {
    if (!prepared) return
    setError(null)
    try {
      if (!searchMm.trim()) throw new Error('Enter the geometric candidate search distance in millimetres.')
      setInspection({ key: inspectionKey, report: inspectFederation(prepared, { day, mode, disciplines: disciplineFilter, searchMm: Number(searchMm), linkedGeometry }) })
    } catch (failure) { report(failure) }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent container={portal} className="max-h-[95vh] overflow-y-auto sm:max-w-4xl" data-testid="federation-playback">
        <DialogHeader>
          <DialogTitle>Coordination playback</DialogTitle>
          <DialogDescription>Review a saved milestone with its pinned native model files. Files stay in this browser session. Viewing a milestone does not edit or issue it.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 md:grid-cols-2">
          <Field>
            <Label htmlFor="federation-receipts">Milestone receipts</Label>
            <Input id="federation-receipts" type="file" accept=".json,application/json" multiple disabled={busy}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? [])
                event.currentTarget.value = ''
                if (files.length) void loadMilestones(files)
              }} />
          </Field>
          <Field>
            <Label htmlFor="federation-snapshots">Pinned model snapshots</Label>
            <Input id="federation-snapshots" type="file" accept=".json,application/json" multiple disabled={busy || !candidate}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? [])
                event.currentTarget.value = ''
                if (files.length) void loadSnapshots(files)
              }} />
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void loadSample()}>Load shifted discipline sample</Button>
          <Button variant="outline" disabled={busy} onClick={() => void loadSample(true)}>Load service clearance sample</Button>
        </div>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        {candidate && <>
          <div className="flex flex-wrap items-end gap-3">
            <Field className="min-w-0 flex-1">
              <Label htmlFor="federation-selection">Milestone</Label>
              <NativeSelect id="federation-selection" value={activeId} disabled={busy} onChange={(event) => {
                const { value } = event.target
                reset()
                setError(null)
                setActiveId(value)
                const match = milestones.find((item) => item.sha256 === value)
                if (match) setDay(match.plan.reviewedOn)
              }}>
                {milestones.map((item) => <option key={item.sha256} value={item.sha256}>{item.plan.milestoneId} · {item.plan.reviewedOn} · {item.sha256.slice(0, 8)}</option>)}
              </NativeSelect>
            </Field>
            <Button disabled={busy} onClick={() => void prepare(candidate)}>{busy ? 'Reading…' : 'Prepare local view'}</Button>
          </div>
          <div className="space-y-1">
            <p className="break-all text-xs text-(--mutiny-muted)">Frame {candidate.plan.frameId} · Receipt {candidate.sha256}</p>
            {candidate.previousSha256 && <p className="break-all text-xs text-(--mutiny-muted)">Previous receipt {candidate.previousSha256}{milestones.some((item) => item.sha256 === candidate.previousSha256) ? ' · loaded' : ' · not loaded'}</p>}
            <ul className="flex flex-wrap gap-2" aria-label="Pinned source coverage">
              {candidate.plan.sources.map((source) =>
                <li key={source.id}><Badge variant="outline" title={source.contentSha256}>
                  {source.discipline} · {source.id} · revision {source.revision} · {snapshots.has(source.contentSha256) ? 'exact bytes loaded' : 'missing'}
                </Badge></li>)}
            </ul>
          </div>
        </>}
        {prepared && <>
          <div className="flex flex-wrap items-end gap-3">
            <Field>
              <Label htmlFor="federation-day">As of</Label>
              <Input id="federation-day" type="date" value={day} onChange={(event) => { setPlaying(false); setDay(event.target.value) }} />
            </Field>
            <Field>
              <Label htmlFor="federation-mode">Show</Label>
              <NativeSelect id="federation-mode" value={mode} onChange={(event) => {
                const { value } = event.target
                if (value === 'coordination' || value === 'planned' || value === 'observed') setMode(value)
              }}>
                <option value="coordination">All coordinated geometry</option>
                <option value="planned">Planned by this date</option>
                <option value="observed">Observed by this date</option>
              </NativeSelect>
            </Field>
            <Button variant="outline" disabled={!previous} onClick={() => { if (previous) { setPlaying(false); setDay(previous) } }}>Previous date</Button>
            <Button variant="outline" disabled={!next} onClick={() => { if (next) { setPlaying(false); setDay(next) } }}>Next date</Button>
            <Button variant="outline" disabled={!playing && !next} onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play dates'}</Button>
          </div>
          <p className="text-xs text-(--mutiny-muted)">Planned activity is not a site observation. No observation means actual progress is unknown.</p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-wrap gap-1" role="group" aria-label="Visible disciplines">
              {disciplines.map((discipline) => {
                const active = disciplineFilter === undefined || disciplineFilter.includes(discipline)
                return <Button key={discipline} variant={active ? 'default' : 'outline'} size="sm" aria-pressed={active} onClick={() => {
                  const chosen = disciplineFilter ?? disciplines
                  const next = active ? chosen.filter((value) => value !== discipline) : [...chosen, discipline]
                  setDisciplineFilter(next.length === disciplines.length ? undefined : next)
                  setRowPage(0)
                }}>{discipline}</Button>
              })}
            </div>
            {bounds && <Button variant="outline" size="sm" aria-pressed={sectionMm !== undefined} onClick={() =>
              setSectionMm(sectionMm === undefined ? Math.round((bounds.min[2] + bounds.max[2]) / 2) : undefined)}>Horizontal section</Button>}
            {bounds && sectionMm !== undefined && <Field>
              <Label htmlFor="federation-section">Section elevation, mm (view only)</Label>
              <Input id="federation-section" type="range" min={Math.floor(bounds.min[2])} max={Math.ceil(bounds.max[2])}
                value={sectionMm} onChange={(event) => setSectionMm(Number(event.target.value))} />
            </Field>}
          </div>
          {view && prepared.frame.scene.nodes.length > 0 &&
            <FederationViewport frame={prepared.frame} visible={view.nodeIds} sectionMm={sectionMm} onUnavailable={setUnavailable} />}
          {unavailable && <Alert><AlertDescription>{unavailable}</AlertDescription></Alert>}
          {view && <p aria-live="polite" className="text-sm">{view.nodeIds.size} visible {view.nodeIds.size === 1 ? 'mesh' : 'meshes'} on {day}</p>}
          <div className="flex flex-wrap items-end gap-3">
            <Field>
              <Label htmlFor="federation-search">Search distance, mm</Label>
              <Input id="federation-search" type="number" min={0} max={1000} value={searchMm} onChange={(event) => setSearchMm(event.target.value)} />
            </Field>
            <Field>
              <Label htmlFor="federation-linked-geometry">Linked geometry</Label>
              <NativeSelect id="federation-linked-geometry" value={linkedGeometry} onChange={(event) =>
                setLinkedGeometry(event.target.value === 'pinned-solids' ? 'pinned-solids' : 'bounds')}>
                <option value="bounds">Use linked bounds only</option>
                <option value="pinned-solids">Measure supported pinned native solids</option>
              </NativeSelect>
            </Field>
            <Button disabled={!view || busy} onClick={runInspection}>Inspect cross-source candidates</Button>
          </div>
          <p className="text-xs text-(--mutiny-muted)">Search checks whole selected bodies. The visual section does not cut the check. Search distance is not a required clearance. Measuring a pinned linked body does not change its review status.</p>
          {currentInspection && <div className="space-y-2" aria-label="Cross-source inspection">
            <Alert><AlertDescription>{currentInspection.counts.candidates} cross-source candidates. {currentInspection.counts.missing} selected references without measurable solids, {currentInspection.counts.approximateBodies} bounds-only bodies and {currentInspection.counts.excluded} excluded members. No clearance established.</AlertDescription></Alert>
            <ul className="max-h-44 space-y-1 overflow-auto text-xs">
              {currentInspection.candidates.map((item) => <li key={item.id}>
                <span className="font-medium">{item.a.memberId} ({item.a.sourceId} rev {item.a.modelRevision}) · {item.b.memberId} ({item.b.sourceId} rev {item.b.modelRevision})</span>
                {' · '}{item.relation === 'overlap' ? `${item.depthMm.toFixed(1)} mm measured overlap` : item.relation === 'distance' ? `${item.gapMm.toFixed(1)} mm measured gap` : `${item.boundsGapMm.toFixed(1)} mm between bounds only (not a measured clash)`}
                {' · '}{[item.boundsLocatorMm.x, item.boundsLocatorMm.y, item.boundsLocatorMm.z].map((x) => x.toFixed(1)).join(', ')} mm bounds locator
              </li>)}
            </ul>
            {currentInspection.counts.omittedCandidates > 0 && <p className="text-xs">Showing the first 120 candidates. Narrow the date or discipline selection to inspect the rest.</p>}
          </div>}
          {prepared.frame.scene.warnings.length > 0 &&
            <Alert><AlertDescription>{prepared.frame.scene.warnings[0]} {prepared.frame.scene.warnings.length > 1 && `+${prepared.frame.scene.warnings.length - 1} more. See the table for each member's coverage.`}</AlertDescription></Alert>}
          {view && <>
            <div className="max-h-60 overflow-auto">
              <table className="w-full border-separate text-left text-xs" aria-label="Coordination member progress">
                <thead><tr>{['Member', 'Source status', 'Planned', 'Observed', '3D coverage'].map((title) => <th key={title} scope="col" className="p-1">{title}</th>)}</tr></thead>
                <tbody>{view.rows.slice(rowPage * 40, rowPage * 40 + 40).map((row) =>
                  <tr key={row.member.id}>
                    <th scope="row" className="p-1 font-medium">{row.member.id} <span className="font-normal text-(--mutiny-muted)">· {row.member.sourceId}</span></th>
                    <td className="p-1" title={row.member.reviewRef}>{row.member.state}</td>
                    <td className="p-1">{plannedLabel[row.planned]}</td>
                    <td className="p-1">{observedLabel[row.observed]}{row.evidence && <span className="block text-(--mutiny-muted)">{row.evidence.date} · {row.evidence.evidenceRef}</span>}</td>
                    <td className="p-1">{byMember.has(row.member.id) ? inspectionCoverage[byMember.get(row.member.id)!.coverage] : geometryLabel[row.geometry]}
                      {byMember.get(row.member.id)?.underlay && <span className="block text-(--mutiny-muted)">
                        {byMember.get(row.member.id)!.underlay!.ref} · {byMember.get(row.member.id)!.underlay!.levelId}</span>}</td>
                  </tr>)}</tbody>
              </table>
            </div>
            {view.rows.length > 40 && <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={rowPage === 0} onClick={() => setRowPage(rowPage - 1)}>Previous members</Button>
              <Button variant="outline" size="sm" disabled={(rowPage + 1) * 40 >= view.rows.length} onClick={() => setRowPage(rowPage + 1)}>Next members</Button>
            </div>}
          </>}
        </>}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
