require_relative '../lib/hqtui'
def expect_error
  begin; yield; rescue Hqtui::Error; return; end
  raise 'Expected a native error'
end
s=Hqtui::Scene.new(width:40,height:8)
ui=Hqtui::UI.new
ui.panel('Custom') { |p| p.text('Ruby → 世界'); p.meter(0.72,label:'CPU'); p.table(['A','B'],[['one','two']]) }
s.set(ui)
text=s.render
raise 'UTF-8' unless text.include?('Ruby → 世界')
raise 'unchanged frame' unless s.render('diff').empty?
expect_error {s.set({type:'missing'})}
raise 'failed update replaced tree' unless s.render == text
expect_error {s.resize(-1,20)}
expect_error {s.render('bad-format')}
raise 'borrowed output was mutated' unless text.include?('Ruby → 世界')
s.resize(20,4)
raise 'resize' unless s.render.lines.length==4
s.close;s.close
expect_error {s.render}
expect_error {Hqtui::Scene.new(theme:'unknown')}
s=Hqtui::Scene.new(width:30,height:9)
ui=Hqtui::UI.new
ui.slider(5,max:10,label:'vol').choices(['One','Two'],chosen:[1]).text_area('typed',size:1).markdown('# Title',size:1)
ui.scroll_area(Hqtui.markdown_lines('some **bold** 世界',width:20),size:1).pixels(2,[0xff0000,'#00ff00',nil,'primary'])
text=s.set(ui).render
['vol ━','( ) One','(●) Two',' typed','Title','some bold 世界','▀'].each {|part| raise "kit: #{part}" unless text.include?(part)}
s.close
raise 'fuzzy' unless Hqtui.fuzzy_filter(['docs','src/main.ts'],'main')==['src/main.ts']
raise 'slider key' unless Hqtui.slider_key(4,'up',step:2)==6 && Hqtui.slider_key(4,'z').nil?
raise 'choice key' unless Hqtui.choice_key(['a','b'],'down',index:0)['chosen']==[1]
raise 'text area' unless Hqtui.text_area_key('日本',1,'enter',width:9)=={'value'=>"日\n本",'cursor'=>2}
raise 'insert' unless Hqtui.text_area_insert('ab',1,'x')['value']=='axb'
expect_error {Hqtui.kit('missing')}
puts 'Ruby: custom widgets, UTF-8, diff, errors, resize, ownership passed'
