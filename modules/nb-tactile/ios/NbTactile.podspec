require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'NbTactile'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = 'MIT'
  s.author         = '!Camera'
  s.homepage       = 'https://github.com/harsha1906-an/NOTBOARING'
  s.platforms      = {
    :ios => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoModulesJSI'
  s.dependency 'React-Core'
  s.dependency 'React-jsi'
  s.dependency 'ReactCommon/turbomodule/core'
  s.frameworks = 'AVFoundation', 'UIKit', 'Metal', 'CoreVideo', 'CoreImage', 'QuartzCore', 'CoreHaptics', 'Vision', 'ImageIO'

  s.source_files = "**/*.{h,m,mm,swift,cpp}"
  s.public_header_files = 'NbFrameBridge.h'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20'
  }

  if defined?(install_modules_dependencies)
    install_modules_dependencies(s)
  end
end
