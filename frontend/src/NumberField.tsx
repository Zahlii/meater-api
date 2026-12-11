/** A labelled number input with a unit after it; `value` null shows an empty field. */
export function NumberField(props: {
  label: string
  unit: string
  value: number | null
  onChange: (value: string) => void
  step: number
  min?: number
  max?: number
  placeholder?: string
}) {
  const { label, unit, onChange, ...input } = props
  return (
    <label>
      {label}
      <input type="number" {...input} value={input.value ?? ''} onChange={(e) => onChange(e.target.value)} />
      {unit}
    </label>
  )
}
