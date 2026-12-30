// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
import { IMAGE_FILTERS, ORIGINAL_IMAGE, type CanvasImageAdjustments } from '../../shared/canvas-images';
export function ImageAdjustments({ value = ORIGINAL_IMAGE, onChange, disabled = false }: { value?: CanvasImageAdjustments; onChange: (value: CanvasImageAdjustments) => void; disabled?: boolean }) {
  return <fieldset className="cv-editor__fields" disabled={disabled}>
    <section className="cv-editor__section"><h3>Filters</h3><div className="cv-image-filters">{IMAGE_FILTERS.map(filter => <button type="button" key={filter.id} aria-pressed={JSON.stringify(value) === JSON.stringify(filter.adjustments)} onClick={() => onChange(filter.adjustments)}>{filter.label}</button>)}</div></section>
    <section className="cv-editor__section"><h3>Adjust image</h3>{([
      ['brightness', 'Brightness', 0, 200, '%'], ['contrast', 'Contrast', 0, 200, '%'], ['saturation', 'Saturation', 0, 200, '%'], ['sepia', 'Warmth', 0, 100, '%'], ['grayscale', 'Grayscale', 0, 100, '%'], ['hue', 'Hue', -180, 180, '°'], ['blur', 'Blur', 0, 12, 'px'],
    ] as const).map(([key, label, min, max, unit]) => <label key={key} className="cv-image-slider"><span>{label}<output>{value[key]}{unit}</output></span><input type="range" aria-label={label} min={min} max={max} step={key === 'blur' ? 0.5 : 1} value={value[key]} onChange={e => onChange({ ...value, [key]: Number(e.target.value) })} /></label>)}
      <button type="button" className="cv-editor__action" onClick={() => onChange(ORIGINAL_IMAGE)}>Reset image adjustments</button>
      <p>The original stays intact. Your adjustments are included when you export.</p>
    </section>
  </fieldset>;
}
