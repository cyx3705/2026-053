import { ComputeClient } from '../../../2026-052-NomosCore/b-code-底座服务/src/compute.js';
import { BATTLE_FIELD_BIN, DATA, RUNTIME } from './paths.js';

export class BattleFieldClient {
  private readonly client: ComputeClient;

  constructor(computeBin = BATTLE_FIELD_BIN, dataDir = DATA, runtimeDir = RUNTIME) {
    this.client = new ComputeClient({ computeBin, dataDir, runtimeDir });
  }

  async frontlineLandscape(signal?: AbortSignal): Promise<Buffer> {
    const result = await this.client.request('frontline.landscape', {}, signal);
    if (result.header.outcome !== 0) {
      throw Error(result.body.toString('utf8') || 'frontline.landscape failed');
    }
    return result.body;
  }

  async frontlineGrid(params: Record<string, string>, signal?: AbortSignal): Promise<Buffer> {
    const result = await this.client.request('frontline.grid', params, signal);
    if (result.header.outcome !== 0) {
      throw Error(result.body.toString('utf8') || 'frontline.grid failed');
    }
    return result.body;
  }

  get status() {
    return this.client.status;
  }

  close() {
    this.client.close();
  }
}
