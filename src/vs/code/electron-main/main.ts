/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../platform/update/common/update.config.contribution.js';

import { app, dialog } from 'electron';
import { unlinkSync, promises } from 'fs';
import { URI } from '../../base/common/uri.js';
import { coalesce, distinct } from '../../base/common/arrays.js';
import { Promises } from '../../base/common/async.js';
import { toErrorMessage } from '../../base/common/errorMessage.js';
import { ExpectedError, setUnexpectedErrorHandler } from '../../base/common/errors.js';
import { IPathWithLineAndColumn, isValidBasename, parseLineAndColumnAware, sanitizeFilePath } from '../../base/common/extpath.js';
import { Event } from '../../base/common/event.js';
import { getPathLabel } from '../../base/common/labels.js';
import { Schemas } from '../../base/common/network.js';
import { basename, resolve } from '../../base/common/path.js';
import { mark } from '../../base/common/performance.js';
import { IProcessEnvironment, isLinux, isMacintosh, isWindows, OS } from '../../base/common/platform.js';
import { cwd } from '../../base/common/process.js';
import { rtrim, trim } from '../../base/common/strings.js';
import { Promises as FSPromises } from '../../base/node/pfs.js';
import { ProxyChannel } from '../../base/parts/ipc/common/ipc.js';
import { Client as NodeIPCClient } from '../../base/parts/ipc/common/ipc.net.js';
import { connect as nodeIPCConnect, serve as nodeIPCServe, Server as NodeIPCServer, XDG_RUNTIME_DIR } from '../../base/parts/ipc/node/ipc.net.js';
import { CodeApplication } from './app.js';
import { localize } from '../../nls.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { ConfigurationService } from '../../platform/configuration/common/configurationService.js';
import { IDiagnosticsMainService } from '../../platform/diagnostics/electron-main/diagnosticsMainService.js';
import { DiagnosticsService } from '../../platform/diagnostics/node/diagnosticsService.js';
import { NativeParsedArgs } from '../../platform/environment/common/argv.js';
import { EnvironmentMainService, IEnvironmentMainService } from '../../platform/environment/electron-main/environmentMainService.js';
import { addArg, parseMainProcessArgv } from '../../platform/environment/node/argvHelper.js';
import { createWaitMarkerFileSync } from '../../platform/environment/node/wait.js';
import { IFileService } from '../../platform/files/common/files.js';
import { FileService } from '../../platform/files/common/fileService.js';
import { DiskFileSystemProvider } from '../../platform/files/node/diskFileSystemProvider.js';
import { SyncDescriptor } from '../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { ILaunchMainService } from '../../platform/launch/electron-main/launchMainService.js';
import { ILifecycleMainService, LifecycleMainService } from '../../platform/lifecycle/electron-main/lifecycleMainService.js';
import { BufferLogger } from '../../platform/log/common/bufferLog.js';
import { ConsoleMainLogger, getLogLevel, ILoggerService, ILogService } from '../../platform/log/common/log.js';
import product from '../../platform/product/common/product.js';
import { IProductService } from '../../platform/product/common/productService.js';
import { IProtocolMainService } from '../../platform/protocol/electron-main/protocol.js';
import { ProtocolMainService } from '../../platform/protocol/electron-main/protocolMainService.js';
import { ITunnelService } from '../../platform/tunnel/common/tunnel.js';
import { TunnelService } from '../../platform/tunnel/node/tunnelService.js';
import { IRequestService } from '../../platform/request/common/request.js';
import { RequestService } from '../../platform/request/electron-utility/requestService.js';
import { ISignService } from '../../platform/sign/common/sign.js';
import { SignService } from '../../platform/sign/node/signService.js';
import { IStateReadService, IStateService } from '../../platform/state/node/state.js';
import { NullTelemetryService } from '../../platform/telemetry/common/telemetryUtils.js';
import { IThemeMainService } from '../../platform/theme/electron-main/themeMainService.js';
import { IUserDataProfilesMainService, UserDataProfilesMainService } from '../../platform/userDataProfile/electron-main/userDataProfile.js';
import { IPolicyService, NullPolicyService } from '../../platform/policy/common/policy.js';
import { NativePolicyService } from '../../platform/policy/node/nativePolicyService.js';
import { FilePolicyService } from '../../platform/policy/common/filePolicyService.js';
import { DisposableStore } from '../../base/common/lifecycle.js';
import { IUriIdentityService } from '../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../platform/uriIdentity/common/uriIdentityService.js';
import { ILoggerMainService, LoggerMainService } from '../../platform/log/electron-main/loggerService.js';
import { LogService } from '../../platform/log/common/logService.js';
import { massageMessageBoxOptions } from '../../platform/dialogs/common/dialogs.js';
import { SaveStrategy, StateService } from '../../platform/state/node/stateService.js';
import { FileUserDataProvider } from '../../platform/userData/common/fileUserDataProvider.js';
import { addUNCHostToAllowlist, getUNCHost } from '../../base/node/unc.js';
import { ThemeMainService } from '../../platform/theme/electron-main/themeMainServiceImpl.js';
import { LINUX_SYSTEM_POLICY_FILE_PATH } from '../../base/common/policy.js';

/**
 * VS Code 의 메인 진입점.
 *
 * 참고: 이 클래스는 둘 이상 존재할 수 있습니다. 예를 들어 VS Code 가 이미
 * 실행 중일 때 명령줄에서 두 번째 인스턴스가 시작되는 경우입니다.
 * 항상 기존 인스턴스와 통신을 시도하여 2개의 VS Code 인스턴스가
 * 동시에 실행되는 것을 방지합니다.
 */
class CodeMain {

	main(): void {
		try {
			this.startup();
		} catch (error) {
			console.error(error.message);
			app.exit(1);
		}
	}

	private async startup(): Promise<void> {

		// 오류 핸들러를 빠르게 설정하여 기본 Electron 오류 다이얼로그가
		// 표시되지 않도록 합니다.
		setUnexpectedErrorHandler(err => console.error(err));

		// 서비스 생성
		const [instantiationService, instanceEnvironment, environmentMainService, configurationService, stateMainService, bufferLogger, productService, userDataProfilesMainService] = this.createServices();

		try {

			// 서비스 초기화
			try {
				await this.initServices(environmentMainService, userDataProfilesMainService, configurationService, stateMainService, productService);
			} catch (error) {

				// 사용자가 해결할 수 있는 오류에 대한 다이얼로그 표시
				this.handleStartupDataDirError(environmentMainService, productService, error);

				throw error;
			}

			// 시작
			await instantiationService.invokeFunction(async accessor => {
				const logService = accessor.get(ILogService);
				const lifecycleMainService = accessor.get(ILifecycleMainService);
				const fileService = accessor.get(IFileService);
				const loggerService = accessor.get(ILoggerService);

				// 메인 IPC 서버 생성 - 서버 역할을 시도합니다.
				// 이 함수에서 오류가 발생하면 첫 번째 인스턴스가 아니라는 뜻이므로
				// 종료하게 됩니다.
				const mainProcessNodeIpcServer = await this.claimInstance(logService, environmentMainService, lifecycleMainService, instantiationService, productService, true);

				// 인스턴스가 실행 중임을 나타내는 잠금 파일 작성
				// (https://github.com/microsoft/vscode/issues/127861#issuecomment-877417451)
				FSPromises.writeFile(environmentMainService.mainLockfile, String(process.pid)).catch(err => {
					logService.warn(`app#startup(): Error writing main lockfile: ${err.stack}`);
				});

				// 성능상 이유로 spdlog 생성을 지연시킵니다. (https://github.com/microsoft/vscode/issues/72906)
				bufferLogger.logger = loggerService.createLogger('main', { name: localize('mainLog', "Main") });

				// 수명 주기
				Event.once(lifecycleMainService.onWillShutdown)(evt => {
					fileService.dispose();
					configurationService.dispose();
					evt.join('instanceLockfile', promises.unlink(environmentMainService.mainLockfile).catch(() => { /* 무시됨 */ }));
				});

				// Inno Setup 가 실행 중인지 확인
				const innoSetupActive = await this.checkInnoSetupMutex(productService);
				if (innoSetupActive) {
					const message = `${productService.nameShort}이 (가) 현재 업데이트 중입니다. 시작하기 전에 업데이트가 완료될 때까지 기다려 주세요.`;
					instantiationService.invokeFunction(this.quit, new Error(message));
					return;
				}

				return instantiationService.createInstance(CodeApplication, mainProcessNodeIpcServer, instanceEnvironment).startup();
			});
		} catch (error) {
			instantiationService.invokeFunction(this.quit, error);
		}
	}

	private createServices(): [IInstantiationService, IProcessEnvironment, IEnvironmentMainService, ConfigurationService, StateService, BufferLogger, IProductService, UserDataProfilesMainService] {
		const services = new ServiceCollection();
		const disposables = new DisposableStore();
		process.once('exit', () => disposables.dispose());

		// 제품 정보
		const productService = { _serviceBrand: undefined, ...product };
		services.set(IProductService, productService);

		// 환경
		const environmentMainService = new EnvironmentMainService(this.resolveArgs(), productService);
		const instanceEnvironment = this.patchEnvironment(environmentMainService); // 인스턴스의 환경으로 `process.env` 를 패치
		services.set(IEnvironmentMainService, environmentMainService);

		// 로거
		const loggerService = new LoggerMainService(getLogLevel(environmentMainService), environmentMainService.logsHome);
		services.set(ILoggerMainService, loggerService);

		// 로그: spdlog 로그를 버퍼링해야 합니다. 우리가 유일한
		// 인스턴스라는 것이 확실해질 때까지 대기해야 합니다. 그렇지 않으면
		// Windows 에서 로그 파일 동시 접근 문제가 발생할 수 있습니다.
		// (https://github.com/microsoft/vscode/issues/41218)
		const bufferLogger = new BufferLogger(loggerService.getLogLevel());
		const logService = disposables.add(new LogService(bufferLogger, [new ConsoleMainLogger(loggerService.getLogLevel())]));
		services.set(ILogService, logService);

		// 파일
		const fileService = new FileService(logService);
		services.set(IFileService, fileService);
		const diskFileSystemProvider = new DiskFileSystemProvider(logService);
		fileService.registerProvider(Schemas.file, diskFileSystemProvider);

		// URI 식별
		const uriIdentityService = new UriIdentityService(fileService);
		services.set(IUriIdentityService, uriIdentityService);

		// 상태
		const stateService = new StateService(SaveStrategy.DELAYED, environmentMainService, logService, fileService);
		services.set(IStateReadService, stateService);
		services.set(IStateService, stateService);

		// 사용자 데이터 프로필
		const userDataProfilesMainService = new UserDataProfilesMainService(stateService, uriIdentityService, environmentMainService, fileService, logService);
		services.set(IUserDataProfilesMainService, userDataProfilesMainService);

		// 사용자 데이터에 FileUserDataProvider 를 사용하여
		// 원자적 읽기 / 쓰기 작업을 가능하게 합니다.
		fileService.registerProvider(Schemas.vscodeUserData, new FileUserDataProvider(Schemas.file, diskFileSystemProvider, Schemas.vscodeUserData, userDataProfilesMainService, uriIdentityService, logService));

		// 정책
		let policyService: IPolicyService | undefined;
		if (isWindows && productService.win32RegValueName) {
			policyService = disposables.add(new NativePolicyService(logService, productService.win32RegValueName));
		} else if (isMacintosh && productService.darwinBundleIdentifier) {
			policyService = disposables.add(new NativePolicyService(logService, productService.darwinBundleIdentifier));
		} else if (isLinux) {
			policyService = disposables.add(new FilePolicyService(URI.file(LINUX_SYSTEM_POLICY_FILE_PATH), fileService, logService));
		} else if (environmentMainService.policyFile) {
			policyService = disposables.add(new FilePolicyService(environmentMainService.policyFile, fileService, logService));
		} else {
			policyService = new NullPolicyService();
		}
		services.set(IPolicyService, policyService);

		// 설정
		const configurationService = new ConfigurationService(userDataProfilesMainService.defaultProfile.settingsResource, fileService, policyService, logService);
		services.set(IConfigurationService, configurationService);

		// 수명 주기
		services.set(ILifecycleMainService, new SyncDescriptor(LifecycleMainService, undefined, false));

		// 요청
		services.set(IRequestService, new SyncDescriptor(RequestService, undefined, true));

		// 테마
		services.set(IThemeMainService, new SyncDescriptor(ThemeMainService));

		// 서명
		services.set(ISignService, new SyncDescriptor(SignService, undefined, false /* 다른 프로세스에서 프록시됨 */));

		// 터널
		services.set(ITunnelService, new SyncDescriptor(TunnelService));

		// 프로토콜 (보안상 이유로 초기에 인스턴스화되며 sync descriptor 사용 안 함)
		services.set(IProtocolMainService, new ProtocolMainService(environmentMainService, userDataProfilesMainService, logService));

		return [new InstantiationService(services, true), instanceEnvironment, environmentMainService, configurationService, stateService, bufferLogger, productService, userDataProfilesMainService];
	}

	private patchEnvironment(environmentMainService: IEnvironmentMainService): IProcessEnvironment {
		const instanceEnvironment: IProcessEnvironment = {
			VSCODE_IPC_HOOK: environmentMainService.mainIPCHandle
		};

		['VSCODE_NLS_CONFIG', 'VSCODE_PORTABLE'].forEach(key => {
			const value = process.env[key];
			if (typeof value === 'string') {
				instanceEnvironment[key] = value;
			}
		});

		Object.assign(process.env, instanceEnvironment);

		return instanceEnvironment;
	}

	private async initServices(environmentMainService: IEnvironmentMainService, userDataProfilesMainService: UserDataProfilesMainService, configurationService: ConfigurationService, stateService: StateService, productService: IProductService): Promise<void> {
		await Promises.settled<unknown>([

			// 환경 서비스 (경로)
			Promise.all<string | undefined>([
				this.allowWindowsUNCPath(environmentMainService.extensionsPath), // UNC 드라이브에서 확장자 경로 활성화...
				environmentMainService.codeCachePath,							 // ...기타 사용자 데이터 기반 경로는 이미 `main.js` 에서 등록됨
				environmentMainService.logsHome.with({ scheme: Schemas.file }).fsPath,
				userDataProfilesMainService.defaultProfile.globalStorageHome.with({ scheme: Schemas.file }).fsPath,
				environmentMainService.workspaceStorageHome.with({ scheme: Schemas.file }).fsPath,
				environmentMainService.localHistoryHome.with({ scheme: Schemas.file }).fsPath,
				environmentMainService.backupHome
			].map(path => path ? promises.mkdir(path, { recursive: true }) : undefined)),

			// 상태 서비스
			stateService.init(),

			// 설정 서비스
			configurationService.initialize()
		]);

		// 상태를 초기화한 후 사용자 데이터 프로필 초기화
		userDataProfilesMainService.init();
	}

	private allowWindowsUNCPath(path: string): string {
		if (isWindows) {
			const host = getUNCHost(path);
			if (host) {
				addUNCHostToAllowlist(host);
			}
		}

		return path;
	}

	private async claimInstance(logService: ILogService, environmentMainService: IEnvironmentMainService, lifecycleMainService: ILifecycleMainService, instantiationService: IInstantiationService, productService: IProductService, retry: boolean): Promise<NodeIPCServer> {

		// 실행용 서버를 설정해 봅니다. 성공하면 우리가
		// 처음 시작하는 인스턴스라는 뜻입니다. 그렇지 않으면
		// 이미 다른 인스턴스가 실행 중일 가능성이 높습니다.
		let mainProcessNodeIpcServer: NodeIPCServer;
		try {
			mark('code/willStartMainServer');
			mainProcessNodeIpcServer = await nodeIPCServe(environmentMainService.mainIPCHandle);
			mark('code/didStartMainServer');
			Event.once(lifecycleMainService.onWillShutdown)(() => mainProcessNodeIpcServer.dispose());
		} catch (error) {

			// 예기치 않은 오류 처리 (예상되는 유일한 오류는 EADDRINUSE 로
			// 다른 VS Code 인스턴스가 실행 중임을 나타냅니다)
			if (error.code !== 'EADDRINUSE') {

				// 사용자가 해결할 수 있는 오류에 대한 다이얼로그 표시
				this.handleStartupDataDirError(environmentMainService, productService, error);

				// 그 외의 모든 런타임 오류는 콘솔에만 출력됩니다
				throw error;
			}

			// 실행 중인 인스턴스가 있으니 연결해 보겠습니다
			let client: NodeIPCClient<string>;
			try {
				client = await nodeIPCConnect(environmentMainService.mainIPCHandle, 'main');
			} catch (error) {

				// 연결 오류를 사용자에게 다이얼로그로 표시하여 처리
				if (!retry || isWindows || error.code !== 'ECONNREFUSED') {
					if (error.code === 'EPERM') {
						this.showStartupWarningDialog(
							localize('secondInstanceAdmin', "{0}의 다른 인스턴스가 이미 관리자 권한으로 실행 중입니다.", productService.nameShort),
							localize('secondInstanceAdminDetail', "다른 인스턴스를 닫고 다시 시도해 주세요."),
							productService
						);
					}

					throw error;
				}

				// Linux 와 OS X 에서 파이프가 남아있는 경우가 있으므로
				// 연결할 수 없으므로 삭제한 후 다시 시도합니다
				try {
					unlinkSync(environmentMainService.mainIPCHandle);
				} catch (error) {
					logService.warn('올바르지 않은 인스턴스 핸들 삭제 불가', error);

					throw error;
				}

				return this.claimInstance(logService, environmentMainService, lifecycleMainService, instantiationService, productService, false);
			}

			// CLI 에서의 테스트는 현재 유일한 인스턴스여야 합니다
			if (environmentMainService.extensionTestsLocationURI && !environmentMainService.debugExtensionHost.break) {
				const msg = `명령줄에서 확장자 테스트를 실행하는 것은 현재 ${productService.nameShort}의 다른 인스턴스가 실행 중이 아닐 때만 지원됩니다.`;
				logService.error(msg);
				client.dispose();

				throw new Error(msg);
			}

			// 다른 인스턴스와 통신하는 데 시간이 오래 걸리면
			// 일부 시간 후 경고 다이얼로그를 표시합니다
			// --wait 로 실행 중에는 기다리는 것이 예상되므로 건너뜁니다.
			// 또한 진단 수집 (--status) 중에는 시간 오래 걸리므로 건너뜁니다.
			let startupWarningDialogHandle: Timeout | undefined = undefined;
			if (!environmentMainService.args.wait && !environmentMainService.args.status) {
				startupWarningDialogHandle = setTimeout(() => {
					this.showStartupWarningDialog(
						localize('secondInstanceNoResponse', "{0}의 다른 인스턴스가 실행 중이지만 응답하지 않습니다.", productService.nameShort),
						localize('secondInstanceNoResponseDetail', "모든 다른 인스턴스를 닫고 다시 시도해 주세요."),
						productService
					);
				}, 10000);
			}

			const otherInstanceLaunchMainService = ProxyChannel.toService<ILaunchMainService>(client.getChannel('launch'), { disableMarshalling: true });
			const otherInstanceDiagnosticsMainService = ProxyChannel.toService<IDiagnosticsMainService>(client.getChannel('diagnostics'), { disableMarshalling: true });

			// 프로세스 정보
			if (environmentMainService.args.status) {
				return instantiationService.invokeFunction(async () => {
					const diagnosticsService = new DiagnosticsService(NullTelemetryService, productService);
					const mainDiagnostics = await otherInstanceDiagnosticsMainService.getMainDiagnostics();
					const remoteDiagnostics = await otherInstanceDiagnosticsMainService.getRemoteDiagnostics({ includeProcesses: true, includeWorkspaceMetadata: true });
					const diagnostics = await diagnosticsService.getDiagnostics(mainDiagnostics, remoteDiagnostics);
					console.log(diagnostics);

					throw new ExpectedError();
				});
			}

			// Windows: 전경 모드 허용
			if (isWindows) {
				await this.windowsAllowSetForegroundWindow(otherInstanceLaunchMainService, logService);
			}

			// 환경 정보 전송...
			logService.trace('실행 중인 인스턴스에 환경 전송 중...');
			await otherInstanceLaunchMainService.start(environmentMainService.args, process.env as IProcessEnvironment);

			// 정리
			client.dispose();

			// 이제 시작했으니 경고 다이얼로그가 방지되도록 합니다
			if (startupWarningDialogHandle) {
				clearTimeout(startupWarningDialogHandle);
			}

			throw new ExpectedError('실행 중인 인스턴스에 환경을 전송했습니다. 종료 중...');
		}

		// --status 사용 정보 출력
		if (environmentMainService.args.status) {
			console.log(localize('statusWarning', "경고: --status 인자는 {0}이 (가) 이미 실행 중일 때만 사용할 수 있습니다. {0}이 (가) 시작한 후 다시 실행해 주세요.", productService.nameShort));

			throw new ExpectedError('종료 중...');
		}

		// 우리가 처음 시작하는 인스턴스라는 것이 확실할 때만
		// VSCODE_PID 변수를 설정합니다. 그렇지 않으면
		// PID 를 잘못 덮어쓰게 됩니다
		process.env['VSCODE_PID'] = String(process.pid);

		return mainProcessNodeIpcServer;
	}

	private handleStartupDataDirError(environmentMainService: IEnvironmentMainService, productService: IProductService, error: NodeJS.ErrnoException): void {
		if (error.code === 'EACCES' || error.code === 'EPERM') {
			const directories = coalesce([environmentMainService.userDataPath, environmentMainService.extensionsPath, XDG_RUNTIME_DIR]).map(folder => getPathLabel(URI.file(folder), { os: OS, tildify: environmentMainService }));

			this.showStartupWarningDialog(
				localize('startupDataDirError', "프로그램 사용자 데이터를 쓸 수 없습니다."),
				localize('startupUserDataAndExtensionsDirErrorDetail', "{0}\n\n다음 디렉터리가 쓰기 가능하도록 확인해 주세요:\n\n{1}", toErrorMessage(error), directories.join('\n')),
				productService
			);
		}
	}

	private showStartupWarningDialog(message: string, detail: string, productService: IProductService): void {

		// 여기에서 동기 변형을 사용합니다. 이 메서드 후
		// 시작 문제로 인해 종료할 가능성이 높기 때문이며
		// 그렇지 않으면 다이얼로그가 사라지는 것처럼 보입니다
		// https://github.com/microsoft/vscode/issues/104493

		dialog.showMessageBoxSync(massageMessageBoxOptions({
			type: 'warning',
			buttons: [localize({ key: 'close', comment: ['&& 접두사는 음소임을 나타냄'] }, "닫기")],
			message,
			detail
		}, productService).options);
	}

	private async windowsAllowSetForegroundWindow(launchMainService: ILaunchMainService, logService: ILogService): Promise<void> {
		if (isWindows) {
			const processId = await launchMainService.getMainProcessId();

			logService.trace('실행 중인 인스턴스에 전경 모드를 허용 중:', processId);

			try {
				(await import('windows-foreground-love')).allowSetForegroundWindow(processId);
			} catch (error) {
				logService.error(error);
			}
		}
	}

	private quit(accessor: ServicesAccessor, reason?: ExpectedError | Error): void {
		const logService = accessor.get(ILogService);
		const lifecycleMainService = accessor.get(ILifecycleMainService);

		let exitCode = 0;

		if (reason) {
			if ((reason as ExpectedError).isExpected) {
				if (reason.message) {
					logService.trace(reason.message);
				}
			} else {
				exitCode = 1; // 외부에 오류 신호 전달

				if (reason.stack) {
					logService.error(reason.stack);
				} else {
					logService.error(`시작 오류: ${reason.toString()}`);
				}
			}
		}

		lifecycleMainService.kill(exitCode);
	}

	private async checkInnoSetupMutex(productService: IProductService): Promise<boolean> {
		if (!(isWindows && productService.win32MutexName && productService.win32VersionedUpdate)) {
			return false;
		}

		try {
			const updatingMutexName = `${productService.win32MutexName}-updating`;
			const mutex = await import('@vscode/windows-mutex');
			return mutex.isActive(updatingMutexName);
		} catch (error) {
			console.error('Inno Setup mutex 확인 실패:', error);
			return false;
		}
	}

	//#region 명령줄 인수 유틸리티

	private resolveArgs(): NativeParsedArgs {

		// 인수 파싱
		const args = this.validatePaths(parseMainProcessArgv(process.argv));

		if (args.wait && !args.waitMarkerFilePath) {
			// --wait 로 시작하면 무작위 임시 파일을 생성하고
			// 시작 인스턴스에 전달합니다. 이 파일을 사용하여
			// 파일이 삭제될 때까지 대기하여 편집된 파일이
			// 닫히고 대기 프로세스가 종료되는지 모니터링합니다.
			//
			// 참고: 대기 표식이 이미 인수로 추가된 경우
			// 이 작업을 수행하지는 않습니다. 이는 VS Code 가
			// CLI 에서 시작되었을 때 발생할 수 있습니다.
			const waitMarkerFilePath = createWaitMarkerFileSync(args.verbose);
			if (waitMarkerFilePath) {
				addArg(process.argv, '--waitMarkerFilePath', waitMarkerFilePath);
				args.waitMarkerFilePath = waitMarkerFilePath;
			}
		}

		if (args.chat) {
			if (args.chat['new-window']) {
				// `--new-window` 플래그를 메인 인수에 적용
				args['new-window'] = true;
			} else if (args.chat['reuse-window']) {
				// `--reuse-window` 플래그를 메인 인수에 적용
				args['reuse-window'] = true;
			} else if (args.chat['profile']) {
				// `--profile` 플래그를 메인 인수에 적용
				args['profile'] = args.chat['profile'];
			} else {
				// 새 창이나 기존 창 재사용에 대한
				// 특정 지침으로 시작하지 않는 경우
				// 항상 현재 작업 디렉터리를 열workspace 로 사용합니다.
				args._ = [cwd()];
			}
		}

		return args;
	}

	private validatePaths(args: NativeParsedArgs): NativeParsedArgs {

		// URL 을 사용할 경우 추적
		if (args['open-url']) {
			args._urls = args._;
			args._ = [];
		}

		// 경로 정규화 및 행 이동 모드 주의
		if (!args['remote']) {
			const paths = this.doValidatePaths(args._, args.goto);
			args._ = paths;
		}

		return args;
	}

	private doValidatePaths(args: string[], gotoLineMode?: boolean): string[] {
		const currentWorkingDir = cwd();
		const result = args.map(arg => {
			let pathCandidate = String(arg);

			let parsedPath: IPathWithLineAndColumn | undefined = undefined;
			if (gotoLineMode) {
				parsedPath = parseLineAndColumnAware(pathCandidate);
				pathCandidate = parsedPath.path;
			}

			if (pathCandidate) {
				pathCandidate = this.preparePath(currentWorkingDir, pathCandidate);
			}

			const sanitizedFilePath = sanitizeFilePath(pathCandidate, currentWorkingDir);

			const filePathBasename = basename(sanitizedFilePath);
			if (filePathBasename /* code 가 루트에서 열리면 비어있을 수 있음 */ && !isValidBasename(filePathBasename)) {
				return null; // 유효하지 않은 파일 이름 허용 안 함
			}

			if (gotoLineMode && parsedPath) {
				parsedPath.path = sanitizedFilePath;

				return this.toPath(parsedPath);
			}

			return sanitizedFilePath;
		});

		const caseInsensitive = isWindows || isMacintosh;
		const distinctPaths = distinct(result, path => path && caseInsensitive ? path.toLowerCase() : (path || ''));

		return coalesce(distinctPaths);
	}

	private preparePath(cwd: string, path: string): string {

		// 뒤따르는 따옴표 제거
		if (isWindows) {
			path = rtrim(path, '"'); // https://github.com/microsoft/vscode/issues/1498
		}

		// 공백 제거
		path = trim(trim(path, ' '), '\t');

		if (isWindows) {

			// 상대 경로인 경우 cwd 로 경로 해결
			path = resolve(cwd, path);

			// Windows 에서 뒤따르는 '.' 문자를 제거하여
			// 유효하지 않은 파일 이름 방지
			path = rtrim(path, '.');
		}

		return path;
	}

	private toPath(pathWithLineAndCol: IPathWithLineAndColumn): string {
		const segments = [pathWithLineAndCol.path];

		if (typeof pathWithLineAndCol.line === 'number') {
			segments.push(String(pathWithLineAndCol.line));
		}

		if (typeof pathWithLineAndCol.column === 'number') {
			segments.push(String(pathWithLineAndCol.column));
		}

		return segments.join(':');
	}

	//#endregion
}

// 메인 시작
const code = new CodeMain();
code.main();
