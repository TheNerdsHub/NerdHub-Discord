const cooldowns = new Map<string, number>();
let nextSweep = 0;

export function checkCooldown(userId: string, commandName: string, cooldownSeconds: number): number | null {
  const key = `${userId}:${commandName}`;
  const now = Date.now();
  if (now >= nextSweep) {
    for (const [entry, expiry] of cooldowns) if (expiry <= now) cooldowns.delete(entry);
    nextSweep = now + 60_000;
  }
  const expiry = cooldowns.get(key);

  if (expiry && expiry > now) {
    return Math.ceil((expiry - now) / 1000);
  }

  cooldowns.set(key, now + cooldownSeconds * 1000);
  return null;
}
