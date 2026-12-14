'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { elementsOfKind, type ModelState } from '@permitzip/bim-kernel'
import { MAX_REVIEW_IFC_BYTES } from '@permitzip/bim-ifc'
import { Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Input, Label, NativeSelect, Textarea } from '@permitzip/bim-ui'
import { initPartGeometry } from '../../contracts/bim/part-geometry'
import { captureBcf } from './capture-bcf'

interface Props {
  model: ModelState | null
  authorized: boolean
  isCurrent: () => boolean
  onClose: () => void
}

export function CaptureBcfDialog({ model, authorized, isCurrent, onClose }: Props) {
  const [file, setFile] = useState<File>()
  const [receipt, setReceipt] = useState('')
  const [view, setView] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [review, setReview] = useState<ReturnType<typeof captureBcf>>()
  const generation = useRef(0)
  useLayoutEffect(() => {
    setReview(undefined)
    setProblem('')
    setBusy(false)
    return () => { generation.current++ }
  }, [model, authorized, file, receipt, view])

  const capture = async () => {
    if (!model || !authorized || !file || !view || busy) return
    const request = generation.current
    setBusy(true)
    setProblem('')
    try {
      if (!isCurrent()) throw new Error('Reconnect to the current saved revision.')
      if (file.size > MAX_REVIEW_IFC_BYTES) throw new Error('Choose an IFC up to 16 MiB.')
      const [bytes] = await Promise.all([file.arrayBuffer(), initPartGeometry()])
      if (request !== generation.current) return
      if (!isCurrent()) throw new Error('The saved model changed. Capture again.')
      setReview(captureBcf(model, authorized, receipt, file.name, new Uint8Array(bytes), view))
    } catch (error) {
      if (request === generation.current) setProblem(error instanceof Error ? error.message : 'Unable to capture the viewpoint.')
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }

  const download = () => {
    if (!review || !authorized || !model) return
    if (!isCurrent()) {
      setReview(undefined)
      setProblem('The saved model changed. Capture again.')
      return
    }
    const url = URL.createObjectURL(new Blob([new Uint8Array(review.bytes)], { type: 'application/zip' }))
    const link = document.createElement('a')
    link.href = url
    link.download = review.fileName
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 30000)
    onClose()
  }

  const views = model ? elementsOfKind(model.elements, 'view').filter((v) => v.viewType === 'three_d' && v.props?.projection === 'orthographic') : []
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="max-h-[90vh] overflow-auto">
      <DialogHeader>
        <DialogTitle>Capture BCF viewpoint</DialogTitle>
        <DialogDescription>Use the exact IFC from a documents.exportBcf run. Capture uses the saved camera and selected components only. Files stay on this device.</DialogDescription>
      </DialogHeader>
      {model && authorized ? <>
        <Field><Label htmlFor="bcf-file">Issued IFC (up to 16 MiB)</Label>
          <Input id="bcf-file" type="file" accept=".ifc" onChange={(e) => setFile(e.target.files?.[0])} /></Field>
        <Field><Label htmlFor="bcf-receipt">BCF metadata.bcf_receipt (JSON)</Label>
          <Textarea id="bcf-receipt" value={receipt} maxLength={8192} onChange={(e) => setReceipt(e.target.value)} /></Field>
        <Field><Label htmlFor="bcf-view">Saved orthographic view at revision {model.revision}</Label>
          <NativeSelect id="bcf-view" value={view} onChange={(e) => setView(e.target.value)}>
            <option value="">{views.length ? 'Select a saved view' : 'Save an orthographic 3D view first'}</option>
            {views.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </NativeSelect></Field>
        {problem && <Alert variant="destructive"><AlertDescription>{problem}</AlertDescription></Alert>}
        {review && <div role="status" className="space-y-1 break-all text-sm">
          <p>{review.message}</p><p>IFC matched · {review.digest}</p>
          <p>Component GlobalIds · {review.componentGlobalIds.join(', ')}</p>
        </div>}
      </> : <p role="status">Open the complete model with edit permission and wait for changes to save.</p>}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        {review ? <Button onClick={download}>Download BCF</Button> :
          <Button disabled={!model || !authorized || !file || !receipt.trim() || !view || busy} onClick={() => void capture()}>{busy ? 'Matching IFC…' : 'Match and capture'}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
