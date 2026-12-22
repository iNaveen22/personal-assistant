import { runDaytonaSmokeTest } from '../services/daytona.js';
async function main() {
    const output = await runDaytonaSmokeTest();
    console.log('Daytona output:', output);
}
main().catch((err) => {
    console.error('Daytona smoke test failed:', err);
    process.exit(1);
});
