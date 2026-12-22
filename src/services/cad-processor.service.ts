import { AppError } from '../utils/errors.js';

export interface CadValidationRequest {
  storagePath: string;
  userId: string;
}

export interface CadValidationResult {
  valid: boolean;
  solidCount: number;
  bboxMm: {
    x: number;
    y: number;
    z: number;
  };
}

export interface CadProcessingProvider {
  readonly name: string;
  validateStep(input: CadValidationRequest): Promise<CadValidationResult>;
}

export class NoopCadProcessingProvider implements CadProcessingProvider {
  public readonly name = 'noop-client-only';

  async validateStep(_input: CadValidationRequest): Promise<CadValidationResult> {
    throw new AppError(
      'SERVER_CAD_UNAVAILABLE',
      501,
      'Server-side CAD processing is not enabled; STEP validation and B-Rep scaling run in the client Web Worker',
    );
  }
}
