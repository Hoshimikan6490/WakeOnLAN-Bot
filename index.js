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
import dotenv from 'dotenv';
dotenv.config({ quiet: true });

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
async function pingHost(address) {
	const pingCmd =
		process.platform === 'win32'
			? `ping -n 1 ${address}`
			: `ping -c 1 ${address}`;
	try {
		const { stdout, stderr } = await execAsync(pingCmd);
		const output = stdout.trim();
		return { ok: !stderr && output !== '', output };
	} catch (err) {
		return { ok: false, output: '' };
	}
}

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

	// 直近のリモートpingの結果（nullは未確認）
	let remoteOk = null;
	let remotePingCount = 0;

	setInterval(async () => {
		// pingの結果を取得して、Botのステータスを更新する
		const { ok: lanOk } = await pingHost(ipAddress);
		if (!lanOk) {
			// 復帰時にすぐリモートも確認できるように、結果を破棄する
			remoteOk = null;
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
			(remoteOk === null || ++remotePingCount >= REMOTE_PING_EVERY)
		) {
			remotePingCount = 0;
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
					try {
						const { stdout, stderr } = await execAsync(
							`wakeonlan -i ${ipAddress} ${macAddress}`,
						);
						if (stderr) {
							await interaction.editReply({
								content: '❌ UnicastでのPCの起動中にエラーが発生しました。',
							});
						}

						const broadcastIPaddress =
							ipAddress.split('.').slice(0, 3).join('.') + '.255';
						const { stdout: broadcastStdout, stderr: broadcastStderr } =
							await execAsync(
								`wakeonlan -i ${broadcastIPaddress} ${macAddress}`,
							);
						if (broadcastStderr) {
							await interaction.editReply({
								content: '❌ BroadcastでのPCの起動中にエラーが発生しました。',
							});
						}

						await interaction.editReply({
							content: '✅ PCの起動コマンドを送信しました。',
						});
					} catch (err) {
						await interaction.editReply({
							content: '❌ PCの起動中に何らかのエラーが発生しました。',
						});
					}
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
					const days = Math.round(client.uptime / 1000 / 3600 / 24);
					const hours = Math.round(client.uptime / 1000 / 3600);
					const minutes = Math.round(client.uptime / 1000 / 60);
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
					// リモート未設定の場合は、LAN内の結果だけをそのまま表示する
					if (!remote) {
						await interaction.editReply({
							content: lan.ok ? lan.output : failureMessage,
						});
						break;
					}
					const format = (label, result) =>
						result.ok
							? `**${label}**：✅ 成功\n\`\`\`\n${result.output}\n\`\`\``
							: `**${label}**：❌ ${failureMessage}`;
					await interaction.editReply({
						content: `${format('LAN内', lan)}\n${format('リモート', remote)}`,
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
