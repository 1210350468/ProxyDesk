import { spawn } from 'node:child_process';
import { colabArguments } from '../src/google-ultra.js';

const args = process.argv.slice(2);
const child = spawn('wsl.exe', colabArguments(args.length ? args : ['--help']), { stdio: 'inherit', windowsHide: true });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
