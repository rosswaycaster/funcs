require 'digest'
require 'json'
package = JSON.parse(File.read(File.join(__dir__, 'package.json')))
Pod::Spec.new do |s|
  s.name = 'FuncsMobile'
  s.version = package['version']
  s.summary = package['description']
  s.homepage = 'https://funcs.com'
  s.license = 'MIT'
  s.author = 'Ross Waycaster'
  s.source = { :git => 'https://github.com/rosswaycaster/funcs.git', :tag => "mobile-v#{s.version}" }
  s.platforms = { :ios => '15.1' }
  s.swift_version = '5.9'
  s.source_files = 'ios/**/*.{h,mm,swift}'
  s.vendored_frameworks = 'dist/FuncsNative.xcframework'
  s.frameworks = 'Accelerate'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  # Only include app-selected assets. Never glob user corrections or task data.
  models = Pod::Config.instance.installation_root.parent.join('funcs')
  if models.directory? && !models.symlink?
    allowed = /\A(?:(?:light|standard|pro|intent)\.base\.func|ettin\.vocab\.json|minilm6\.vocab\.txt|[a-zA-Z0-9_-]+\.(?:func|mobile\.json))\z/
    files = models.children.select { |file| allowed.match?(file.basename.to_s) && file.file? && !file.symlink? }
    unless files.empty?
      # CocoaPods ignores resources outside the package. Copy the app's files
      # into its generated resource bundle without modifying node_modules.
      names = files.sort.map { |file| file.basename.to_s }
      # CocoaPods merges existing bundles. A changed file list must replace
      # the entire bundle so removed assets don't survive incremental builds.
      bundle = "FuncsModels-#{Digest::SHA256.hexdigest(names.join("\n"))[0, 16]}"
      s.resource_bundles = { bundle => [] }
      s.script_phase = {
        :name => 'Bundle Funcs models',
        :execution_position => :after_compile,
        :input_files => names.map { |name| "${PODS_ROOT}/../../funcs/#{name}" },
        :output_files => names.map { |name| "${CONFIGURATION_BUILD_DIR}/#{bundle}.bundle/#{name}" },
        :script => <<~'SCRIPT'
          set -eu
          i=0
          while [ "$i" -lt "$SCRIPT_INPUT_FILE_COUNT" ]; do
            source=$(printenv "SCRIPT_INPUT_FILE_$i")
            destination=$(printenv "SCRIPT_OUTPUT_FILE_$i")
            if [ -L "$source" ] || [ -L "$(dirname "$source")" ]; then
              echo "error: Funcs model files and folders must not be symlinks"
              exit 1
            fi
            cp "$source" "$destination"
            i=$((i + 1))
          done
        SCRIPT
      }
    end
  end
  install_modules_dependencies(s)
end
