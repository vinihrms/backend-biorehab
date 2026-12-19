const MAX_REVOKED_ENTRIES = 20_000;

class TokenRevocationStore {
  private revokedJtis = new Map<string, number>();

  private prune(nowMs: number) {
    for (const [jti, expiresAtMs] of this.revokedJtis.entries()) {
      if (expiresAtMs <= nowMs) {
        this.revokedJtis.delete(jti);
      }
    }

    while (this.revokedJtis.size >= MAX_REVOKED_ENTRIES) {
      const oldestKey = this.revokedJtis.keys().next().value;
      if (oldestKey === undefined) break;
      this.revokedJtis.delete(oldestKey);
    }
  }

  revoke(jti: string, expiresAtMs: number, nowMs = Date.now()): void {
    if (!jti || expiresAtMs <= nowMs) {
      return;
    }
    if (this.revokedJtis.size >= MAX_REVOKED_ENTRIES) {
      this.prune(nowMs);
    }
    this.revokedJtis.set(jti, expiresAtMs);
  }

  isRevoked(jti: string | undefined, nowMs = Date.now()): boolean {
    if (!jti) {
      return false;
    }
    const expiresAtMs = this.revokedJtis.get(jti);
    if (expiresAtMs === undefined) {
      return false;
    }
    if (expiresAtMs <= nowMs) {
      this.revokedJtis.delete(jti);
      return false;
    }
    return true;
  }

  resetAllForTests(): void {
    this.revokedJtis.clear();
  }
}

export const tokenRevocationStore = new TokenRevocationStore();
