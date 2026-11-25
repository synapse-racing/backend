export const vehicleSkinIds = [
  'none',
  'llamas',
  'llamas2',
  'llamas3',
  'llamas-fuego',
  'calaveras',
  'calaveras2',
  'calaveras3',
  'calaveras4',
  'calaveras5',
  'calaveras6',
  'calaveras7',
  'calaveras8',
  'calaveras9',
  'calaveras10',
  'calaveras11',
  'calaveras12',
  'toxico',
  'toxico3',
  'toxico4',
  'ajedrez',
  'trippyajedrez',
  'trippy',
  'malla',
  'pinchos',
  'pinchos2',
  'thorn',
  'metal',
  'metal2',
  'metal3',
  'metal4',
  'metal5',
  'animal',
  'animal2',
  'animal3',
  'pintura',
  'pistolas',
  'playboy',
  'mujeres',
  'caras',
  'cerebro',
  'cerebros',
  'hormigas',
  'zombie',
  'urban-1',
  'urban-2',
  'urban-3',
  'photo-border',
] as const;

export type VehicleSkinId = (typeof vehicleSkinIds)[number];
export const vehicleSkinModes = ['wrap', 'tint'] as const;
export type VehicleSkinMode = (typeof vehicleSkinModes)[number];

export interface VehicleAppearance {
  modelId: 'formula' | 'gt' | 'prototype';
  primaryColor: string;
  secondaryColor: string;
  rimColor: string;
  finish: 'matte' | 'satin' | 'metallic';
  livery: 'solid' | 'stripe' | 'split';
  number: number;
  skin?: VehicleSkinId;
  skinScale?: number;
  skinMode?: VehicleSkinMode;
}
export const defaultAppearance: Readonly<VehicleAppearance> = Object.freeze({
  modelId: 'formula',
  primaryColor: '#ff692f',
  secondaryColor: '#f4ead3',
  rimColor: '#d7dce0',
  finish: 'satin',
  livery: 'solid',
  number: 7,
});
export function parseAppearance(value: unknown): VehicleAppearance | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (
    !['formula', 'gt', 'prototype'].includes(v.modelId as string) ||
    !['matte', 'satin', 'metallic'].includes(v.finish as string) ||
    !['solid', 'stripe', 'split'].includes(v.livery as string)
  )
    return null;
  if (
    ![v.primaryColor, v.secondaryColor, v.rimColor].every(
      (color) => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color),
    )
  )
    return null;
  if (
    typeof v.number !== 'number' ||
    !Number.isInteger(v.number) ||
    v.number < 1 ||
    v.number > 99
  )
    return null;
  const { skin, skinScale, skinMode } = v;
  if (skin !== undefined && !vehicleSkinIds.some((id) => id === skin))
    return null;
  if (
    skinScale !== undefined &&
    (typeof skinScale !== 'number' ||
      !Number.isFinite(skinScale) ||
      skinScale < 0.5 ||
      skinScale > 3)
  )
    return null;
  if (
    skinMode !== undefined &&
    !vehicleSkinModes.some((mode) => mode === skinMode)
  )
    return null;
  return {
    modelId: v.modelId as VehicleAppearance['modelId'],
    primaryColor: (v.primaryColor as string).toLowerCase(),
    secondaryColor: (v.secondaryColor as string).toLowerCase(),
    rimColor: (v.rimColor as string).toLowerCase(),
    finish: v.finish as VehicleAppearance['finish'],
    livery: v.livery as VehicleAppearance['livery'],
    number: v.number,
    ...(skin === undefined ? {} : { skin: skin as VehicleSkinId }),
    ...(skinScale === undefined
      ? {}
      : { skinScale: Math.round(skinScale * 100) / 100 }),
    ...(skinMode === undefined
      ? {}
      : { skinMode: skinMode as VehicleSkinMode }),
  };
}
export interface AppearanceProfile {
  appearance: VehicleAppearance;
  customized: boolean;
}
