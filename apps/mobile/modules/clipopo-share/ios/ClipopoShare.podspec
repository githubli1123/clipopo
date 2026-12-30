Pod::Spec.new do |s|
  s.name = 'ClipopoShare'
  s.version = '0.1.0'
  s.summary = 'Clipopo account and background share queue'
  s.homepage = 'https://clipopo.com'
  s.author = 'Clipopo'
  s.license = { :type => 'Proprietary' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.source = { :path => '.' }
  s.source_files = '*.swift'
  s.dependency 'ExpoModulesCore'
end
