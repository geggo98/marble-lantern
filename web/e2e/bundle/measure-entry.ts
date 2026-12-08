// Entry of the measurement build of the online code (docs/plans/2026-12-08-online-transport.spec.md, criterion 4 and "Budgets"). The app shell of phase P6 does not exist
// yet and no file of the shipped app imports `src/online/gate.ts`, so a normal build holds no online chunk. This entry stands in for the shell: it loads the gate and the
// other modules that the screens of P6 will use (pairing runner, QR code, share and storage-risk helpers, invite parser) with `import()` behind the same test on
// `VITE_ML_SIGNAL_URL` that the shell will use. Used only by vite.measure.config.ts; nothing ships it.
if (import.meta.env.VITE_ML_SIGNAL_URL) {
  void import('../../src/online/gate.ts');
  void import('../../src/online/contacts/pairing-runner.ts');
  void import('../../src/online/contacts/qr.ts');
  void import('../../src/online/contacts/share.ts');
  void import('../../src/online/contacts/storage-risk.ts');
  void import('../../src/online/contacts/invite.ts');
}
