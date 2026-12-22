import { Daytona } from '@daytona/sdk';
function getDaytonaClient() {
    const apiKey = process.env.DAYTONA_API_KEY?.trim();
    if (!apiKey) {
        throw new Error('DAYTONA_API_KEY is missing. Create one at https://app.daytona.io/dashboard/keys');
    }
    return new Daytona({ apiKey });
}
export async function runDaytonaSmokeTest() {
    const daytona = getDaytonaClient();
    const sandbox = await daytona.v0.create({
        language: 'typescript',
    });
    try {
        const response = await sandbox.process.executeCommand('echo "Hello, World!"');
        return String(response?.result ?? '').trim();
    }
    finally {
        await sandbox.delete();
    }
}
