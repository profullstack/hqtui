<?php
require_once __DIR__.'/../src/Hqtui.php';
function check($value,$message) {if(!$value)throw new RuntimeException($message);}
function expectError($fn) {try {$fn();}catch(RuntimeException $e){return;}throw new RuntimeException('Expected native error');}
$s=new \Hqtui\Scene(40,8);
$ui=new \Hqtui\UI();
$ui->panel('Custom',function($p){$p->text('PHP → 世界');$p->meter(.72,['label'=>'CPU']);$p->table(['A','B'],[['one','two']]);});
$s->set($ui);$text=$s->render();
check(str_contains($text,'PHP → 世界'),'UTF-8');
check($s->render('diff')==='','unchanged frame');
expectError(fn()=>$s->set(['type'=>'missing']));
check($s->render()===$text,'failed update replaced tree');
expectError(fn()=>$s->resize(-1,20));expectError(fn()=>$s->render('bad-format'));
$s->resize(20,4);check(substr_count($s->render(),"\n")===4,'resize');
$s->close();$s->close();expectError(fn()=>$s->render());
expectError(fn()=>new \Hqtui\Scene(40,8,'unknown'));
$s=new \Hqtui\Scene(30,9);$ui=new \Hqtui\UI();
$ui->slider(5,['max'=>10,'label'=>'vol'])->choices(['One','Two'],['chosen'=>[1]])->textArea('typed',['size'=>1])->markdown('# Title',['size'=>1]);
$ui->scrollArea(\Hqtui\Kit::markdownLines('some **bold** 世界',20),['size'=>1])->pixels(2,[0xff0000,'#00ff00',null,'primary']);
$text=$s->set($ui)->render();$s->close();
foreach(['vol ━','( ) One','(●) Two',' typed','Title','some bold 世界','▀'] as $part) check(str_contains($text,$part),"kit: $part");
check(\Hqtui\Kit::fuzzyFilter(['docs','src/main.ts'],'main')===['src/main.ts'],'fuzzy');
check(\Hqtui\Kit::sliderKey(4,'up',['step'=>2])==6&&\Hqtui\Kit::sliderKey(4,'z')===null,'slider key');
check(\Hqtui\Kit::choiceKey(['a','b'],'down',['index'=>0])['chosen']===[1],'choice key');
check(\Hqtui\Kit::textAreaKey('日本',1,'enter',9)==['value'=>"日\n本",'cursor'=>2],'text area');
check(\Hqtui\Kit::textAreaInsert('ab',1,'x')['value']==='axb','insert');
expectError(fn()=>\Hqtui\Kit::call('missing',[]));
echo "PHP: custom widgets, UTF-8, diff, errors, resize, ownership passed\n";
