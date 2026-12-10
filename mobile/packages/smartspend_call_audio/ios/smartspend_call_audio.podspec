#
# The iOS side of smartspend_call_audio for CocoaPods builds; Swift Package Manager builds read
# smartspend_call_audio/Package.swift.
#
Pod::Spec.new do |s|
  s.name             = 'smartspend_call_audio'
  s.version          = '0.0.1'
  s.summary          = 'The live call audio: one AVAudioEngine with voice processing for the microphone and the assistant voice.'
  s.description      = <<-DESC
The live call audio: one AVAudioEngine with voice processing for the microphone and the assistant voice, route changes and interruptions.
                       DESC
  s.homepage         = 'https://github.com/mahmoudtaherr111/smartspend_mini_all'
  s.license          = { :type => 'Proprietary' }
  s.author           = { 'SmartSpend' => '' }
  s.source           = { :path => '.' }
  s.source_files = 'smartspend_call_audio/Sources/smartspend_call_audio/**/*.swift'
  s.dependency 'Flutter'
  s.platform = :ios, '15.0'
  s.frameworks = 'AVFoundation'

  # Flutter.framework does not contain a i386 slice.
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'i386' }
  s.swift_version = '5.0'
end
