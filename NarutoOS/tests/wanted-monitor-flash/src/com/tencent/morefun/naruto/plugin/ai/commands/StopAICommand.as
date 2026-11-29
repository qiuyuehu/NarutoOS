package com.tencent.morefun.naruto.plugin.ai.commands {
  import base.ApplicationData;
  import flash.events.Event;
  import flash.events.EventDispatcher;
  import flash.events.TimerEvent;
  import flash.utils.Timer;
  import com.tencent.morefun.naruto.plugin.ui.box.BoxManager;
  import flash.display.InteractiveObject;
  import flash.events.MouseEvent;
  public class StopAICommand extends EventDispatcher {
    public var type:String;
    public function StopAICommand(type:String) { super(); this.type = type; }
    public function call():void {
      ++ApplicationData.singleton.stopAICalls;
      ApplicationData.singleton.stoppedAIType = type;
      var delayedReward:Timer = new Timer(2000, 1);
      delayedReward.addEventListener(TimerEvent.TIMER_COMPLETE, function(event:TimerEvent):void {
        delayedReward.stop();
        ++ApplicationData.singleton.lateWantedCallbackRuns;
        var box:Object = BoxManager.getBoxByName("ItemIconBox");
        var button:InteractiveObject = box != null && box.content != null ?
          box.content.getChildByName("okBtn") as InteractiveObject : null;
        if (button != null) {
          button.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true));
        }
      });
      delayedReward.start();
      var mode:String = ApplicationData.singleton.stopConfirmMode;
      if (mode == "never") return;
      if (mode == "delayed") {
        var timer:Timer = new Timer(ApplicationData.singleton.stopConfirmDelay, 1);
        timer.addEventListener(TimerEvent.TIMER_COMPLETE, function(event:TimerEvent):void {
          timer.stop();
          dispatchEvent(new Event("loadingEnd"));
        });
        timer.start();
        return;
      }
      dispatchEvent(new Event("loadingEnd"));
    }
  }
}
