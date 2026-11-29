package com.tencent.morefun.naruto.plugin.crew.module.bag.gift
{
    import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
    import flash.events.MouseEvent;
    import fixture.NativeBox;
    import fixture.NativeClip;

    public final class CommGiftView extends NativeBox
    {
        public var closeButton:NativeClip = new NativeClip("close_btn");
        public var confirms:int;

        public function CommGiftView(buttonVisible:Boolean)
        {
            super("commGiftView");
            closeButton.label = "Confirmar";
            closeButton.visible = buttonVisible;
            closeButton.addEventListener(MouseEvent.CLICK, onConfirm);
            content.close_btn = closeButton;
            content.addChild(closeButton);
        }

        private function onConfirm(event:MouseEvent):void
        {
            confirms++;
            BoxManager.beginHide(this);
        }
    }
}
