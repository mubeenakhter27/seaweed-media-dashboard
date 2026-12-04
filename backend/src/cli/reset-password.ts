/**
 * Reset a dashboard password from the server (e.g. a forgotten super admin password):
 *   docker compose exec backend node dist/cli/reset-password.js <username> <new-password>
 * Ends that user's existing sessions.
 */
import mongoose from 'mongoose';
import * as bcrypt from 'bcrypt';

async function main() {
  const [username, password] = process.argv.slice(2);
  if (!username || !password) {
    process.stderr.write('usage: reset-password.js <username> <new-password>\n');
    process.exit(2);
  }
  if (password.length < 8) throw new Error('Password must be at least 8 characters');
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://mongo:27017/seaweed');
  const res = await mongoose.connection.collection('users').updateOne(
    { username: username.trim().toLowerCase() },
    {
      $set: { passwordHash: await bcrypt.hash(password, 10), disabled: false },
      $inc: { tokenVersion: 1 },
    },
  );
  await mongoose.disconnect();
  if (!res.matchedCount) throw new Error(`No user "${username}"`);
  process.stdout.write(`Password reset for "${username}". Takes effect within 30 seconds.\n`);
}

main().catch((err) => {
  process.stderr.write(`${err?.message || err}\n`);
  process.exit(1);
});
