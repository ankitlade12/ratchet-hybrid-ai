import process from 'node:process';

// The Firestore emulator smoke check (D-06). firebase emulators:exec starts the emulator, under
// Java 21 through mise, and runs this with FIRESTORE_EMULATOR_HOST set. Only the status is checked,
// since the root URL's body is unspecified (research A10). Nothing secret may go in the
// environment: emulators:exec logs all of it to firebase-debug.log (Pitfall 16).
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (host) {
  const response = await fetch(`http://${host}/`);
  console.log(`emulator-ping: status ${response.status}`);
  process.exitCode = response.status === 200 ? 0 : 1;
} else {
  console.error(
    'emulator-ping: FIRESTORE_EMULATOR_HOST is not set. Run: mise x -- npm run smoke:emulator',
  );
  process.exitCode = 1;
}
