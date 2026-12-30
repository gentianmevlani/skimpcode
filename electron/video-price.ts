/** What OpenRouter's public list says one clip costs, for the request `genVideo` sends. */
export interface PricedModel {
  readonly supported_resolutions?: readonly string[];
  readonly generate_audio?: boolean | null;
  readonly pricing_skus?: Readonly<Record<string, string>>;
}

/** Dollars for a clip of `seconds` made from one picture. Null when the list has no price by the second (Seedance charges by tokens). */
export function clipPrice(model: PricedModel | undefined, seconds: number): number | null {
  const first = (...names: string[]) => names.map((n) => Number(model?.pricing_skus?.[n])).find((v) => v > 0);
  // The size and sound `genVideo` asks for: 1080p where there is one, sound where the model makes it.
  const size = model?.supported_resolutions?.includes('1080p') ? '_1080p' : '';
  const sound = model?.generate_audio ? '_with_audio' : '_without_audio';
  const dollars = first(`duration_seconds${sound}${size}`, `duration_seconds${sound}`, `duration_seconds${size}`, 'duration_seconds');
  const cents = first(`cents_per_video_output_second${size}`, 'cents_per_second_output');
  const second = dollars ?? (cents === undefined ? undefined : cents / 100);
  return second === undefined ? null : second * seconds + (first('cents_per_image_input') ?? 0) / 100;
}
