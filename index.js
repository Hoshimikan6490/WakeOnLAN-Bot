import {
	Client,
	GatewayIntentBits,
	PresenceUpdateStatus,
	ActivityType,
	SlashCommandBuilder,
	REST,
	Routes,
	MessageFlags,
} from 'discord.js';
import { promisify } from 'node:util';
import { exec } from 'node:child_process';
const execAsync = promisify(exec);

// .envがない場合は、実行環境の環境変数をそのまま使う
try {
	process.loadEnvFile();
} catch (err) {
	if (err.code !== 'ENOENT') throw err;
}

const client = new Client({
	intents: [GatewayIntentBits.Guilds],
});

//////////////////////////////////////////////////////////////
// load config
const token = process.env.token;
const ownerID = process.env.ownerID;
const usageGuildID = process.env.usageGuildID;
const ipAddress = process.env.ipAddress;
const macAddress = process.env.macAddress;
const remoteIpAddress = process.env.remoteIpAddress;

// 定期ping何回につき1回、リモート用IPアドレスにもpingするか
const REMOTE_PING_EVERY = 5;

//////////////////////////////////////////////////////////////
// Ping
// 日本語版WindowsのpingはShift_JISで出力するため、UTF-8として読めない場合は読み替える
function decodeOutput(buffer) {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
	} catch {
		return new TextDecoder('shift_jis').decode(buffer);
	}
}

async function pingHost(address) {
	const isWindows = process.platform === 'win32';
	const pingCmd = isWindows ? `ping -n 1 ${address}` : `ping -c 1 ${address}`;
	try {
		const { stdout, stderr } = await execAsync(pingCmd, {
			encoding: 'buffer',
		});
		const output = decodeOutput(stdout).trim();
		// Windowsは「宛先ホストに到達できません」でも正常終了するため、
		// 応答行（IPv4はTTL、IPv6は時間）があるかを確認する
		const replied = isWindows
			? /TTL=|(time|時間)\s*[=<]\s*\d+\s*ms/i.test(output)
			: output !== '';
		return { ok: stderr.length === 0 && replied, output };
	} catch (err) {
		return { ok: false, output: '' };
	}
}

// 直近のリモートpingの結果（nullは未確認）
let remoteOk = null;
let remotePingCount = 0;
// PC復帰直後はVPNなどの接続が遅れることがあるため、この回数までは毎回確認する
let remoteRetryLeft = REMOTE_PING_EVERY;

//////////////////////////////////////////////////////////////
// Command definition
client.commands = [];
const wake = new SlashCommandBuilder()
	.setName('wake')
	.setDescription('PCを起動します。');
const ping = new SlashCommandBuilder()
	.setName('ping')
	.setDescription('Pingを測定します。');
const uptime = new SlashCommandBuilder()
	.setName('uptime')
	.setDescription('Botの稼働時間を表示します。');
const status = new SlashCommandBuilder()
	.setName('status')
	.setDescription('PCのオンライン状態を確認します。');
client.commands.push(wake);
client.commands.push(ping);
client.commands.push(uptime);
client.commands.push(status);

//////////////////////////////////////////////////////////////
// Online status
client.on('clientReady', async () => {
	const rest = new REST({ version: '10' }).setToken(token);
	try {
		await rest.put(
			Routes.applicationGuildCommands(client.user.id, usageGuildID),
			{ body: await client.commands },
		);
		console.log('スラッシュコマンドの再読み込みに成功しました。');
	} catch (err) {
		console.log(
			`❌ スラッシュコマンドの再読み込み時にエラーが発生しました：\n${err}`,
		);
	}

	console.log(`Logged in as ${client.user.tag} on ${Date()}!`);

	setInterval(async () => {
		// pingの結果を取得して、Botのステータスを更新する
		const { ok: lanOk } = await pingHost(ipAddress);
		if (!lanOk) {
			// 復帰時にすぐリモートも確認できるように、結果を破棄する
			remoteOk = null;
			remoteRetryLeft = REMOTE_PING_EVERY;
			client.user.setStatus(PresenceUpdateStatus.DoNotDisturb);
			client.user.setActivity(
				`Pingに応答がありません。PCがオフラインになっているか、IPアドレスの設定が誤っています。`,
				{
					type: ActivityType.Watching,
				},
			);
			return;
		}

		if (
			remoteIpAddress &&
			((!remoteOk && remoteRetryLeft > 0) ||
				++remotePingCount >= REMOTE_PING_EVERY)
		) {
			remotePingCount = 0;
			remoteRetryLeft = Math.max(remoteRetryLeft - 1, 0);
			remoteOk = (await pingHost(remoteIpAddress)).ok;
		}

		// リモート未設定の場合は、LAN内の成功だけで「オンライン」にする
		let presence = PresenceUpdateStatus.Online;
		let message = `pingに成功しました。`;
		if (remoteIpAddress) {
			if (remoteOk) {
				message = `LAN内・リモートの両方でpingに成功しました。`;
			} else {
				presence = PresenceUpdateStatus.Idle;
				message = `LAN内のpingに成功しました。`;
			}
		}
		client.user.setStatus(presence);
		client.user.setActivity(message, {
			type: ActivityType.Playing,
		});
	}, 30000);
});

//////////////////////////////////////////////////////////////
// Command handling
client.on('interactionCreate', async (interaction) => {
	try {
		if (
			!interaction.inGuild() ||
			interaction.user.id !== ownerID ||
			interaction.guild.id !== usageGuildID
		) {
			await interaction.reply({
				content:
					'このBOTは、特定のサーバーの特定のユーザーのみが利用できます。不明な点やご質問などは、[サポートサーバー](https://discord.gg/uYYaVRuUuJ)からお問い合わせください。',
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		if (interaction.isCommand()) {
			const { commandName } = interaction;

			await interaction.deferReply({
				flags: MessageFlags.Ephemeral,
			});

			switch (commandName) {
				case 'wake': {
					// 片方が失敗してももう片方は送信し、結果はまとめて返信する
					const failed = [];
					const sendMagicPacket = async (label, getAddress) => {
						try {
							const { stderr } = await execAsync(
								`wakeonlan -i ${getAddress()} ${macAddress}`,
							);
							if (stderr) failed.push(label);
						} catch (err) {
							console.error(err);
							failed.push(label);
						}
					};
					await sendMagicPacket('Unicast', () => ipAddress);
					await sendMagicPacket(
						'Broadcast',
						() => ipAddress.split('.').slice(0, 3).join('.') + '.255',
					);

					await interaction.editReply({
						content: failed.length
							? `❌ ${failed.join('と')}でのPCの起動中にエラーが発生しました。`
							: '✅ PCの起動コマンドを送信しました。',
					});
					break;
				}
				case 'ping': {
					const latency = Date.now() - interaction.createdTimestamp;
					const APILatency =
						Math.round(client.ws.ping) === -1
							? 'N/A'
							: Math.round(client.ws.ping);
					await interaction.editReply({
						content: `🏓 Latency is \`${latency}ms\`. \nAPI Latency is \`${APILatency}ms\`.`,
					});
					break;
				}
				case 'uptime': {
					const days = Math.floor(client.uptime / 1000 / 3600 / 24);
					const hours = Math.floor(client.uptime / 1000 / 3600);
					const minutes = Math.floor(client.uptime / 1000 / 60);
					await interaction.editReply({
						content: `起動から \`${days}\` 日 \`${hours % 24}\` 時間 \`${minutes % 60}\` 分経過しています。`,
					});
					break;
				}
				case 'status': {
					const [lan, remote] = await Promise.all([
						pingHost(ipAddress),
						remoteIpAddress ? pingHost(remoteIpAddress) : null,
					]);
					const failureMessage =
						'Pingに応答がありません。PCがオフラインになっているか、IPアドレスの設定が誤っています。';
					// 定期pingのステータスにも、今回のリモートの結果を反映する
					if (remote && lan.ok) {
						remoteOk = remote.ok;
						remotePingCount = 0;
					}
					// リモート未設定の場合は、LAN内の結果だけをそのまま表示する
					if (!remote) {
						await interaction.editReply({
							content: lan.ok ? lan.output : failureMessage,
						});
						break;
					}
					// LAN内で応答があるのにリモートだけ失敗する場合は、原因を絞って案内する
					const remoteFailureMessage = lan.ok
						? 'Pingに応答がありません。VPNなどの接続状態か、リモート用IPアドレスの設定を確認してください。'
						: failureMessage;
					const format = (label, result, errorMessage) =>
						result.ok
							? `**${label}**：✅ 成功\n\`\`\`\n${result.output}\n\`\`\``
							: `**${label}**：❌ ${errorMessage}`;
					await interaction.editReply({
						content: `${format('LAN内', lan, failureMessage)}\n${format('リモート', remote, remoteFailureMessage)}`,
					});
					break;
				}
				default:
					await interaction.editReply({
						content: '不明なコマンドです。',
					});
			}
		}
	} catch (err) {
		console.error(`Error handling command:\n`);
		console.error(err);
	}
});

client.login(token);
