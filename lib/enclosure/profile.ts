import { shapeFor, type Customization, type EnclosureParams, type Spec } from '@/lib/schemas'

/** Free-form briefs get the same treatments as samples with the same functions. */
export function caseDefaults(spec: Pick<Spec, 'functions' | 'form_factor' | 'parameters'>) {
  const form = spec.form_factor
  const has = (id: Spec['functions'][number]['id']) => spec.functions.some(f => f.id === id)
  const base = shapeFor(form)
  const design = (profile: NonNullable<EnclosureParams['profile']>, color: string, shape = base.shape) =>
    ({ ...base, profile, color, shape, finish: 'matte' as const })
  if (form === 'keypad' && has('scroll_wheel') && !has('rgb_led') && !spec.parameters.some(p => p.key === 'key_count'))
    return design('controls', '#373941', 'puck')
  if (form === 'mouse' || form === 'keypad') return design('controls', 'black')
  if (form === 'tag') return design('tracker', 'white')
  if (form === 'wearable' || form === 'remote' || has('hid_gamepad')) return design('controls', '#303239')
  if (has('sense_soil_moisture')) return design('plant', 'white', 'puck')
  if (has('sense_distance')) return design('range', '#292b30', 'capsule')
  if (has('sense_co2')) return design('air', 'white')
  if (has('sense_pressure')) return design('weather', '#a5c4d3', 'pebble')
  if (has('display_text') || has('display_graphics')) return design('instrument', '#d6dfde')
  if ((has('rgb_led') || has('status_led')) && (has('sense_light') || has('sense_motion')) && !has('audible_alert'))
    return design('lamp', '#2a2b30', 'puck')
  if (has('scroll_wheel') || has('audio_output')) return design('controls', '#373941', 'puck')
  if (has('audible_alert') || has('sense_motion')) return design('alarm', '#f4ede0', 'pebble')
  return design('instrument', '#b7c2c6', form === 'box' ? 'pebble' : base.shape)
}

/** Keep generated choices out of the user's saved overrides on subsequent edits. */
export function resolvedCustom(custom: Customization, params?: EnclosureParams): Customization {
  if (!params) return custom
  const { color, shape, finish, mount } = params
  return { ...custom, enclosure: { color, shape, finish, mount, ...custom.enclosure } }
}
