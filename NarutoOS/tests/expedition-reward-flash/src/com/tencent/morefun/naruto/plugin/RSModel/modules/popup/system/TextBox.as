package com.tencent.morefun.naruto.plugin.RSModel.modules.popup.system
{
    import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
    import flash.events.MouseEvent;
    import flash.text.TextField;
    import fixture.NativeBox;
    import fixture.NativeClip;

    public final class TextBox extends NativeBox
    {
        public var confirms:int;
        private var accept:Function;

        public function TextBox(text:String, accept:Function)
        {
            super("TextBox");
            this.accept = accept;
            var label:TextField = new TextField();
            label.text = text;
            content.txt = label;
            content.addChild(label);
            var yes:NativeClip = new NativeClip("yesBtn");
            yes.addEventListener(MouseEvent.CLICK, onConfirm);
            content.addChild(yes);
            content.addChild(new NativeClip("noBtn"));
        }

        public function completeClose():void
        {
            BoxManager.detach(this, accept);
        }

        private function onConfirm(event:MouseEvent):void
        {
            confirms++;
            BoxManager.beginHide(this);
        }
    }
}
