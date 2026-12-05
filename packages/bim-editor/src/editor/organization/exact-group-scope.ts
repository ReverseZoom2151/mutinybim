import { activeCategoryRegistry, elementClass, type ModelState } from '@permitzip/bim-kernel'

interface ExactGroupScope {
  readonly key: string
  readonly label: string
  readonly ids: readonly string[]
}

/** Counts only the current native selection. Names are display labels, never grouping keys. */
export function exactGroupScopes(model: ModelState, selected: readonly string[]): readonly ExactGroupScope[] {
  const classes = activeCategoryRegistry()
  const items = new Map<string, { key: string; label: string; ids: string[] }>()
  const distinct = new Set(selected)
  const add = (key: string, label: string, id: string) => {
    const found = items.get(key)
    if (found) found.ids.push(id)
    else items.set(key, { key, label, ids: [id] })
  }
  for (const id of distinct) {
    const element = model.elements[id]
    if (!element || ('deleted' in element && element.deleted)) continue
    const cls = elementClass(model.elements, element, classes)
    if (cls) add('class:' + cls, 'Class · ' + (classes.classes.getClass(cls)?.label ?? cls), id)
    if ('typeId' in element && typeof element.typeId === 'string') {
      const type = model.elements[element.typeId]
      if (!type || ('deleted' in type && type.deleted)) continue
      const label = type.kind === 'part_type' ? type.definition.typeName : 'name' in type ? type.name : null
      add('type:' + type.id, 'Type · ' + (label || type.id), id)
    }
  }
  const scopes = [...items.values()].filter((item) => item.ids.length < distinct.size)
  const collisions = new Map<string, number>()
  for (const scope of scopes) collisions.set(scope.label, (collisions.get(scope.label) ?? 0) + 1)
  return scopes.map((scope) => (collisions.get(scope.label) ?? 0) > 1
    ? { ...scope, label: scope.label + ' (' + scope.key.slice(scope.key.indexOf(':') + 1) + ')' }
    : scope).sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key))
}
