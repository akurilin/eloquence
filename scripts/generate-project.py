#!/usr/bin/env python3
"""Generate the Xcode project without third-party build tools."""
from pathlib import Path
import hashlib

ROOT = Path(__file__).resolve().parent.parent

def ident(value):
    return hashlib.sha1(value.encode()).hexdigest()[:24].upper()

objects = []
def add(name, body):
    objects.append(f'{ident(name)} = {{ {body} }};')
    return ident(name)

sources = []
references = []
for path in sorted((ROOT / 'Eloquence').glob('*.swift')):
    reference = add(path.name, f'isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = "{path.name}"; sourceTree = "<group>";')
    references.append(reference)
    sources.append(add('build' + path.name, f'isa = PBXBuildFile; fileRef = {reference};'))

asset_name = 'Assets.xcassets'
asset_reference = add(asset_name, f'isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = {asset_name}; sourceTree = "<group>";')
references.append(asset_reference)
asset_build = add('build' + asset_name, f'isa = PBXBuildFile; fileRef = {asset_reference};')

# One pace implementation shared with Eloquence Web: bundle the web file itself, not a copy.
script_reference = add('assemblyai-coaching.js', 'isa = PBXFileReference; lastKnownFileType = sourcecode.javascript; name = "assemblyai-coaching.js"; path = "../tools/speech-inspector/assemblyai-coaching.js"; sourceTree = "<group>";')
references.append(script_reference)
script_build = add('buildassemblyai-coaching.js', f'isa = PBXBuildFile; fileRef = {script_reference};')

product = add('product', 'isa = PBXFileReference; explicitFileType = wrapper.application; path = Eloquence.app; sourceTree = BUILT_PRODUCTS_DIR;')
source_phase = add('sources', f'isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = ({",".join(sources)},); runOnlyForDeploymentPostprocessing = 0;')
framework_phase = add('frameworks', 'isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0;')
resource_phase = add('resources', f'isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = ({asset_build},{script_build},); runOnlyForDeploymentPostprocessing = 0;')
app_group = add('appgroup', f'isa = PBXGroup; path = Eloquence; sourceTree = "<group>"; children = ({",".join(references)},);')
products = add('products', f'isa = PBXGroup; name = Products; sourceTree = "<group>"; children = ({product},);')
group = add('rootgroup', f'isa = PBXGroup; sourceTree = "<group>"; children = ({app_group},{products},);')

project_configs, target_configs = [], []
for mode in ('Debug', 'Release'):
    project_configs.append(add('project' + mode, f'''isa = XCBuildConfiguration; name = {mode}; buildSettings = {{
        SDKROOT = iphoneos; IPHONEOS_DEPLOYMENT_TARGET = 26.0; CLANG_ENABLE_MODULES = YES;
        SWIFT_VERSION = 5.0; SWIFT_STRICT_CONCURRENCY = complete;
        SWIFT_OPTIMIZATION_LEVEL = "{'-Onone' if mode == 'Debug' else '-O'}";
        DEBUG_INFORMATION_FORMAT = "{'dwarf' if mode == 'Debug' else 'dwarf-with-dsym'}";
        SWIFT_ACTIVE_COMPILATION_CONDITIONS = "{'DEBUG' if mode == 'Debug' else ''}";
    }};'''))
    target_configs.append(add('target' + mode, f'''isa = XCBuildConfiguration; name = {mode}; buildSettings = {{
        PRODUCT_NAME = Eloquence; PRODUCT_BUNDLE_IDENTIFIER = dev.alex.eloquence.prototype;
        ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
        CODE_SIGN_STYLE = Automatic; GENERATE_INFOPLIST_FILE = YES;
        INFOPLIST_FILE = Eloquence/Info.plist;
        INFOPLIST_KEY_CFBundleDisplayName = Eloquence;
        INFOPLIST_KEY_NSMicrophoneUsageDescription = "Stream your speech to AssemblyAI to measure your speaking pace.";
        INFOPLIST_KEY_UILaunchScreen_Generation = YES;
        INFOPLIST_KEY_UIApplicationSceneManifest_Generation = YES;
        INFOPLIST_KEY_UISupportedInterfaceOrientations = UIInterfaceOrientationPortrait;
        TARGETED_DEVICE_FAMILY = 1; SUPPORTED_PLATFORMS = "iphoneos iphonesimulator";
        SUPPORTS_MACCATALYST = NO; SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD = NO;
        CURRENT_PROJECT_VERSION = 1; MARKETING_VERSION = 0.1.0;
        LD_RUNPATH_SEARCH_PATHS = "$(inherited) @executable_path/Frameworks";
    }};'''))
project_list = add('projectconfiglist', f'isa = XCConfigurationList; buildConfigurations = ({",".join(project_configs)},); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release;')
target_list = add('targetconfiglist', f'isa = XCConfigurationList; buildConfigurations = ({",".join(target_configs)},); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release;')
target = add('target', f'isa = PBXNativeTarget; buildConfigurationList = {target_list}; buildPhases = ({source_phase},{framework_phase},{resource_phase},); buildRules = (); dependencies = (); name = Eloquence; productName = Eloquence; productReference = {product}; productType = "com.apple.product-type.application";')
project = add('project', f'isa = PBXProject; attributes = {{ LastUpgradeCheck = 2700; }}; buildConfigurationList = {project_list}; compatibilityVersion = "Xcode 14.0"; developmentRegion = en; knownRegions = (en,Base,); mainGroup = {group}; productRefGroup = {products}; projectDirPath = ""; projectRoot = ""; targets = ({target},);')
(ROOT / 'Eloquence.xcodeproj/project.pbxproj').write_text('// !$*UTF8*$!\n{ archiveVersion = 1; classes = {}; objectVersion = 56; objects = {\n' + '\n'.join(objects) + f'\n}}; rootObject = {project}; }}\n')
(ROOT / 'Eloquence.xcodeproj/xcshareddata/xcschemes/Eloquence.xcscheme').write_text(f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="2700" version="1.3">
<BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES"><BuildActionEntries><BuildActionEntry buildForTesting="NO" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES"><BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{target}" BuildableName="Eloquence.app" BlueprintName="Eloquence" ReferencedContainer="container:Eloquence.xcodeproj"/></BuildActionEntry></BuildActionEntries></BuildAction>
<LaunchAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" launchStyle="0" useCustomWorkingDirectory="NO" ignoresPersistentStateOnLaunch="NO" debugDocumentVersioning="YES" debugServiceExtension="internal" allowLocationSimulation="YES"><BuildableProductRunnable runnableDebuggingMode="0"><BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{target}" BuildableName="Eloquence.app" BlueprintName="Eloquence" ReferencedContainer="container:Eloquence.xcodeproj"/></BuildableProductRunnable></LaunchAction>
<ProfileAction buildConfiguration="Release" shouldUseLaunchSchemeArgsEnv="YES" savedToolIdentifier="" useCustomWorkingDirectory="NO" debugDocumentVersioning="YES"><BuildableProductRunnable runnableDebuggingMode="0"><BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{target}" BuildableName="Eloquence.app" BlueprintName="Eloquence" ReferencedContainer="container:Eloquence.xcodeproj"/></BuildableProductRunnable></ProfileAction>
<AnalyzeAction buildConfiguration="Debug"/><ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/>
</Scheme>''')
